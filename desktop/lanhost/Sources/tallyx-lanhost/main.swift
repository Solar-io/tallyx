// tallyx-lanhost --data DIR [--port N]
//
// The LAN host of one library (devsync spec 8.12), run by the Mac app (src-tauri/src/lanhost.rs).
// It never sees the library key: the app writes one line, "<mailboxId> <authKey>", to standard input
// (never an argument, which other users of the Mac could list), and that is the only mailbox there is.
// Prints "listening <port>" once ready. Standard input closing (Tallyx stopped sharing, quit or
// crashed) ends the program, so a listener never outlives the app.
import DevsyncCore
import DevsyncHost
import Foundation

func die(_ message: String) -> Never {
    FileHandle.standardError.write(Data("tallyx-lanhost: \(message)\n".utf8))
    exit(1)
}

var data: String?
var wanted: UInt16 = 0
var args = Array(CommandLine.arguments.dropFirst())
while args.count >= 2 {
    let flag = args.removeFirst(), value = args.removeFirst()
    switch flag {
    case "--data": data = value
    case "--port": wanted = UInt16(value) ?? 0
    default: die("unknown argument \(flag)")
    }
}
guard let data, args.isEmpty else { die("usage: tallyx-lanhost --data DIR [--port N]") }
let secret = (readLine() ?? "").split(separator: " ").map(String.init)
guard secret.count == 2, let authKey = try? b64urlDecode(secret[1]), authKey.count == 32 else {
    die("expected the mailbox on standard input")
}

var config = RelayConfig()
config.registerLocalOnly = true                 // nobody on the network can create a mailbox
config.maxMailboxes = 1                         // and nobody on this Mac can add a second one
config.corsOrigins = ["tauri://localhost"]      // the Mac app's page; browser pages are refused

do {
    let directory = URL(fileURLWithPath: data)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                            attributes: [.posixPermissions: 0o700])
    let engine = RelayEngine(storage: try FileStorage(directory: directory), config: config)
    _ = try engine.registerLocal(mailboxId: secret[0], authKey: authKey)

    let advertisement = BonjourAdvertisement(app: "tallyx")
    // The port used before is kept, because paired devices have it. A listener just stopped can
    // hold it for a moment, so it is retried before another port is taken.
    var server = DevsyncHostServer(engine: engine, port: wanted, bonjour: advertisement)
    Task {
        var port: UInt16?
        for _ in 0..<(wanted == 0 ? 0 : 6) where port == nil {
            server = DevsyncHostServer(engine: engine, port: wanted, bonjour: advertisement)
            port = try? await server.start()
            if port == nil { server.stop(); try? await Task.sleep(nanoseconds: 200_000_000) }
        }
        if port == nil {
            server = DevsyncHostServer(engine: engine, port: 0, bonjour: advertisement)
            do { port = try await server.start() } catch { die("\(error)") }
        }
        print("listening \(port!)")
        fflush(stdout)
    }
    Thread.detachNewThread {
        while readLine() != nil {}
        exit(0)
    }
    dispatchMain()
} catch {
    die("\(error)")
}

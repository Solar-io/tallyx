// tallyx-lanhost --data DIR [--port N] [--origin ORIGIN ...]
//
// The LAN host of one library (devsync spec 8.12), run by the Mac app (src-tauri/src/lanhost.rs).
// It never sees the library key: the app writes one line, "<mailboxId> <authKey>", to standard input
// (never an argument, which other users of the Mac could list), and that is the only mailbox there is.
// Each --origin is a web page the person allowed to connect (none by default).
// Prints "listening <port>" once ready, or "port-busy" and exits when the port asked for is taken: paired
// devices and any proxy in front of this host have that port, so another one is never taken in its place.
// Standard input closing (Tallyx stopped sharing, quit or
// crashed) ends the program, so a listener never outlives the app.
import DevsyncCore
import DevsyncHost
import Foundation
import LanHostRules

func die(_ message: String) -> Never {
    FileHandle.standardError.write(Data("tallyx-lanhost: \(message)\n".utf8))
    exit(1)
}

var data: String?
var wanted: UInt16 = 0
var origins = ["tauri://localhost"]             // the Mac app's page
var args = Array(CommandLine.arguments.dropFirst())
while args.count >= 2 {
    let flag = args.removeFirst(), value = args.removeFirst()
    switch flag {
    case "--data": data = value
    case "--port": wanted = UInt16(value) ?? 0
    case "--origin": origins.append(value)
    default: die("unknown argument \(flag)")
    }
}
guard let data, args.isEmpty else { die("usage: tallyx-lanhost --data DIR [--port N] [--origin ORIGIN ...]") }
let secret = (readLine() ?? "").split(separator: " ").map(String.init)
guard secret.count == 2, let authKey = try? b64urlDecode(secret[1]), authKey.count == 32 else {
    die("expected the mailbox on standard input")
}

let config = lanHostConfig(origins: origins)

// Global, so held for the life of the program: a listener's server must not be freed.
var server: DevsyncHostServer?

do {
    let directory = URL(fileURLWithPath: data)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                            attributes: [.posixPermissions: 0o700])
    let engine = RelayEngine(storage: try FileStorage(directory: directory), config: config)
    _ = try engine.registerLocal(mailboxId: secret[0], authKey: authKey)

    let advertisement = BonjourAdvertisement(app: "tallyx")
    // The port used before is kept, because paired devices have it. A listener just stopped can
    // hold it for a moment, so it is retried before giving up.
    Task {
        for attempt in 1...6 {
            let next = DevsyncHostServer(engine: engine, port: wanted, bonjour: advertisement)
            server = next
            do {
                let port = try await next.start()
                print("listening \(port)")
                fflush(stdout)
                return
            } catch {
                next.stop()
                if attempt < 6 { try? await Task.sleep(nanoseconds: 200_000_000); continue }
                if wanted == 0 { die("\(error)") }
                print("port-busy")
                fflush(stdout)
                die("port \(wanted) cannot be used: \(error)")
            }
        }
    }
    Thread.detachNewThread {
        while readLine() != nil {}
        exit(0)
    }
    dispatchMain()
} catch {
    die("\(error)")
}

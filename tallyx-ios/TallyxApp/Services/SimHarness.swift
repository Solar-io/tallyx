#if DEBUG
import Foundation
import SwiftData
import UserNotifications
import TallyxCore

/// Simulator proof only (D_DESIGN 6; a DEBUG build, and only when the environment variable
/// `TALLYX_SIM_HARNESS` names a directory). It reads one JSON command per line from `<dir>/cmd.jsonl`, does
/// what the Settings screens do through the same runtime and session calls, and writes `<dir>/state.json`.
/// It never exists in a release build.
///
/// Only the commands appended while this process runs are performed. Lines already in `cmd.jsonl` when the
/// app launches belong to an earlier run and are skipped, so a relaunch never replays them.
/// `scripts/ios-sim-harness.sh` also empties the directory before each launch.
@MainActor
final class SimHarness {
    private let dir: URL
    private let session: LibrarySession
    private var done = 0
    private var running = false

    /// `-TallyxSimDamageStore YES`: overwrite the open library's store file before it is opened, for the
    /// recovery screen test.
    static func damageStoreIfRequested(_ registry: LibraryRegistry) {
        guard UserDefaults.standard.bool(forKey: "TallyxSimDamageStore"),
              case .device(let id) = registry.recordedMode else { return }
        let store = registry.deviceStoreURL(libraryId: id)
        for suffix in ["-wal", "-shm"] { try? FileManager.default.removeItem(atPath: store.path + suffix) }
        try? Data(String(repeating: "not a database ", count: 500).utf8).write(to: store)
    }

    /// DEBUG launch argument `-TallyxSimOpen settings` or `-TallyxSimOpen sync`: where Browse › Settings opens.
    static var launchOpen: String? {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-TallyxSimOpen"), args.indices.contains(i + 1) else { return nil }
        return args[i + 1]
    }

    static func startIfRequested(session: LibrarySession) {
        // once per process: two loops would run every command twice
        guard keep == nil, let path = ProcessInfo.processInfo.environment["TALLYX_SIM_HARNESS"], !path.isEmpty else { return }
        let h = SimHarness(dir: URL(fileURLWithPath: path), session: session)
        h.run()
        keep = h
    }
    private static var keep: SimHarness?

    private init(dir: URL, session: LibrarySession) { self.dir = dir; self.session = session }

    private func run() {
        guard !running else { return }
        running = true
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let existing = (try? String(contentsOf: dir.appendingPathComponent("cmd.jsonl"), encoding: .utf8)) ?? ""
        done = existing.split(separator: "\n").count
        Task { @MainActor in
            while true {
                await processCommands()
                await writeState()
                try? await Task.sleep(nanoseconds: 300_000_000)
            }
        }
    }

    private func processCommands() async {
        guard let text = try? String(contentsOf: dir.appendingPathComponent("cmd.jsonl"), encoding: .utf8) else { return }
        let lines = text.split(separator: "\n").map(String.init)
        while done < lines.count {
            let line = lines[done]
            done += 1
            guard let obj = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any], let op = obj["op"] as? String else { continue }
            var result = "ok"
            do { try await perform(op, obj) } catch { result = "error: \(error.localizedDescription)" }
            let entry = "\(done) \(op) \(result)\n"
            if let h = try? FileHandle(forWritingTo: dir.appendingPathComponent("results.log")) { h.seekToEndOfFile(); h.write(Data(entry.utf8)); try? h.close() }
            else { try? entry.write(to: dir.appendingPathComponent("results.log"), atomically: true, encoding: .utf8) }
        }
    }

    private func tasks() -> [TaskEntity] { (try? session.container.mainContext.fetch(FetchDescriptor<TaskEntity>())) ?? [] }
    private func find(_ title: String) -> TaskEntity? { tasks().first { $0.title == title } }

    private func perform(_ op: String, _ o: [String: Any]) async throws {
        guard let rt = session.runtime else { throw LibraryWriterError.unavailable }
        let w = session.writer
        switch op {
        case "createTask":
            var d = TaskDraft(title: o["title"] as? String ?? "untitled")
            if let s = o["reminderInSeconds"] as? Double { d.reminderAt = Date().addingTimeInterval(s) }
            if let n = o["list"] as? String { d.categoryId = try await w.createCategory(CategoryDraft(name: n)) }
            for n in o["tags"] as? [String] ?? [] { d.tagIds.append(try await w.createTag(TagDraft(name: n))) }
            if let n = o["dueInDays"] as? Int { d.dueDate = Calendar.current.date(byAdding: .day, value: n, to: Date()) }
            d.dueTime = o["dueTime"] as? String
            if let p = o["priority"] as? String { d.priority = Priority(rawValue: p) ?? .none }
            if let p = o["parent"] as? String { d.parentTaskId = find(p)?.id }
            _ = try await w.createTask(d)
        case "setTitle":
            if let t = find(o["from"] as? String ?? "") { try await w.updateTask(id: t.id, TaskPatch(title: o["to"] as? String)) }
        case "complete":
            if let t = find(o["title"] as? String ?? "") { try await w.setCompleted(id: t.id, true) }
        case "archive":
            if let t = find(o["title"] as? String ?? "") { try await w.archiveTask(id: t.id) }
        case "lan": try await rt.setLanHosting(o["on"] as? Bool ?? true)
        case "origins": try rt.setWebOrigins(o["list"] as? [String] ?? [])
        case "relay": try await rt.turnOnRelay(url: o["url"] as? String ?? "")
        case "relayOff": await rt.turnOffRelay()
        case "join":   // "address": the host:port the person confirmed
            try await session.join(code: o["code"] as? String ?? "", sameLibrary: o["same"] as? Bool ?? false, confirmedAddress: o["address"] as? String)
        case "joinAsync":
            let code = o["code"] as? String ?? ""
            Task { @MainActor in _ = try? await session.join(code: code, firstPullTimeout: 60) }
        case "removeDevice": try await rt.removeDevice()
        case "requestCode": try await rt.requestCode(email: o["email"] as? String ?? "")
        case "signIn":
            try await rt.signIn(email: o["email"] as? String ?? "", code: o["code"] as? String ?? "")
            if rt.config.relayURL == nil { try await rt.turnOnRelay() }
        case "authorize": _ = await NotificationManager.shared.requestAuthorization()
        case "background": await rt.enteredBackground()
        case "foreground": await rt.becameActive()
        default: throw LibrarySyncError.notAllowed("unknown op \(op)")
        }
    }

    private func writeState() async {
        let rt = session.runtime
        let pending = await UNUserNotificationCenter.current().pendingNotificationRequests()
        let authorization = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        let iso = ISO8601DateFormatter()
        var s: [String: Any] = [
            "mode": String(describing: session.mode),
            "notifications": String(describing: authorization),
            "tasks": tasks().map { ["id": $0.id, "title": $0.title, "completed": $0.isCompleted, "reminderAt": $0.reminderAt.map(iso.string) ?? NSNull()] as [String: Any] },
            "pending": pending.map { r -> [String: Any] in
                let next = (r.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate()
                return ["id": r.identifier, "fires": next.map(iso.string) ?? NSNull()]
            },
        ]
        if let rt {
            s["hostPort"] = rt.hostPort ?? NSNull()
            s["wifi"] = WifiAddress.current() ?? NSNull()
            s["code"] = (try? rt.pairingCode()) ?? NSNull()
            s["relayURL"] = rt.config.relayURL ?? NSNull()
            s["offeredRelayURL"] = rt.offeredRelayURL ?? NSNull()
            s["lanHosting"] = rt.config.lanHosting
            s["needsRepair"] = rt.config.needsRepair
            s["halted"] = rt.halted
            s["lastError"] = rt.lastError ?? NSNull()
            s["status"] = ["relay": rt.statusLine("relay"), "lan": rt.statusLine("lan")]
            s["canRemoveDevice"] = rt.canRemoveDevice
            s["devices"] = rt.devices.map { ["id": $0.id, "name": $0.name ?? NSNull(), "self": $0.isSelf, "pending": $0.pending] as [String: Any] }
            s["joining"] = session.joining.map { ["waiting": $0.waiting, "tasks": $0.tasks] as [String: Any] } ?? NSNull()
            s["retiring"] = await rt.retiringCount()
        }
        if let data = try? JSONSerialization.data(withJSONObject: s, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: dir.appendingPathComponent("state.json"), options: .atomic)
        }
    }
}
#endif

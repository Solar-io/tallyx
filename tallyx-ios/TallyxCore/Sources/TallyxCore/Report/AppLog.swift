// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 solar.io
//
// The app's own log, kept on this iPhone so a person can read, copy and attach it (Settings, Error log).
// The web app's src/lib/log/appLog.ts. No free text is ever stored: an entry is an event from the fixed
// list below, plus at most an error's type and code, a position in this app's source and an HTTP status.
// So it cannot hold a task, a list name, a key, a code or an address.

import Foundation

public enum LogEvent: String, Codable, CaseIterable, Sendable {
    case appStarted = "app-started"
    case openFailed = "open-failed"
    case saveFailed = "save-failed"
    case syncFailed = "sync-failed"
    case joinFailed = "join-failed"
    case backupFailed = "backup-failed"
    case restoreDone = "restore-done"
    case restoreFailed = "restore-failed"
    case reminderFailed = "reminder-failed"
    case startClean = "start-clean"

    public var label: String {
        switch self {
        case .appStarted: return "Tallyx opened"
        case .openFailed: return "The tasks on this iPhone could not be opened"
        case .saveFailed: return "A change could not be saved"
        case .syncFailed: return "Sync failed"
        case .joinFailed: return "Joining a library did not finish"
        case .backupFailed: return "A backup could not be written"
        case .restoreDone: return "A backup was restored"
        case .restoreFailed: return "A restore failed"
        case .reminderFailed: return "A reminder could not be set"
        case .startClean: return "Start clean was used"
        }
    }

    var isProblem: Bool { self != .appStarted && self != .restoreDone && self != .startClean }
}

public struct LogEntry: Codable, Equatable, Sendable {
    public var at: String
    public var event: LogEvent
    /// Error type and code, never its message.
    public var name: String?
    /// `File.swift:line` in this app.
    public var location: String?
    /// HTTP status.
    public var status: Int?

    public var line: String {
        let extra = [name, status.map { "status \($0)" }, location].compactMap { $0 }.joined(separator: ", ")
        return "\(at)  \(event.label)" + (extra.isEmpty ? "" : " (\(extra))")
    }
}

public final class AppLog: @unchecked Sendable {
    public static let shared = AppLog()
    public static let key = "tallyx.log"
    public static let max = 300
    /// As many as the web app attaches to a report.
    public static let maxRecentErrors = 10

    private let defaults: UserDefaults
    private let lock = NSLock()

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func entries() -> [LogEntry] {
        guard let data = defaults.data(forKey: Self.key) else { return [] }
        return (try? JSONDecoder().decode([LogEntry].self, from: data)) ?? []
    }

    public func log(_ event: LogEvent, error: Error? = nil, status: Int? = nil, at date: Date = Date(),
                    file: String = #fileID, line: UInt = #line) {
        lock.lock()
        defer { lock.unlock() }
        let stamp = ISO8601DateFormatter()
        stamp.formatOptions = [.withInternetDateTime]
        var entry = LogEntry(at: stamp.string(from: date), event: event)
        entry.name = error.map(Self.describe)
        entry.status = status == 0 ? nil : status
        if event.isProblem { entry.location = "\(file.split(separator: "/").last ?? ""):\(line)" }
        var all = entries()
        // a sync that fails every few seconds must not push everything else out
        if let last = all.last, last.event == entry.event, last.name == entry.name,
           last.status == entry.status, last.location == entry.location {
            all.removeLast()
        }
        all.append(entry)
        defaults.set(try? JSONEncoder().encode(Array(all.suffix(Self.max))), forKey: Self.key)
    }

    public func recentErrors() -> [LogEntry] {
        Array(entries().filter { $0.event.isProblem }.suffix(Self.maxRecentErrors))
    }

    public func text(header: [String] = []) -> String {
        let lines = entries().map(\.line)
        return (header + [""] + (lines.isEmpty ? ["Nothing logged yet."] : lines)).joined(separator: "\n") + "\n"
    }

    private static let domains: [String] = [
        NSCocoaErrorDomain, NSURLErrorDomain, NSPOSIXErrorDomain, NSOSStatusErrorDomain, "NSSQLiteErrorDomain",
    ]

    /// Type and code only. A message, a path or an associated value can hold what the person typed.
    static func describe(_ error: Error) -> String {
        let ns = error as NSError
        var parts: [String] = []
        if domains.contains(ns.domain) {
            parts.append("\(ns.domain) \(ns.code)")
        } else {
            let type = String(reflecting: Swift.type(of: error))
            parts.append(type == "NSError" ? "Error" : type)
        }
        if let under = ns.userInfo[NSUnderlyingErrorKey] as? NSError, domains.contains(under.domain) {
            parts.append("\(under.domain) \(under.code)")
        }
        if let sqlite = ns.userInfo["NSSQLiteErrorDomain"] as? Int { parts.append("sqlite \(sqlite)") }
        return parts.joined(separator: " / ")
    }
}

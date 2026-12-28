import Foundation
import CryptoKit

// Port of src/lib/recurrence/successor.ts and sha256.ts: the shared, pure successor rules. No store,
// no clock, no I/O: the caller passes the rows in. The id is what makes two devices that complete the
// same instance converge on one successor record (OSS_DEVICE_FIRST_PLAN 5.2), so it must equal the
// web's byte for byte; Tests/Fixtures/device-parity.json pins it.

/// RFC 4648 base32, lowercase alphabet, no padding.
public func base32(_ bytes: [UInt8]) -> String {
    let alphabet = Array("abcdefghijklmnopqrstuvwxyz234567")
    var out = ""
    var acc = 0
    var bits = 0
    for b in bytes {
        acc = (acc << 8) | Int(b)
        bits += 8
        while bits >= 5 {
            out.append(alphabet[(acc >> (bits - 5)) & 31])
            bits -= 5
        }
        acc &= (1 << bits) - 1
    }
    if bits > 0 { out.append(alphabet[(acc << (5 - bits)) & 31]) }
    return out
}

/// `occ_` + base32(SHA-256(`seriesId|nextDueDate`))[0:24].
public func successorId(seriesId: String, nextDueDate: String) -> String {
    let digest = Array(SHA256.hash(data: Data("\(seriesId)|\(nextDueDate)".utf8)))
    return "occ_" + String(base32(digest).prefix(successorIdSliceLength))
}

/// Length of the base32 slice in a successor id. The web uses 24; changing it breaks parity on purpose
/// in the break-it run.
let successorIdSliceLength = 24

/// The fields of a completed instance the successor is derived from.
public struct SuccessorSource: Equatable, Sendable {
    public var id: String
    public var title: String
    public var notes: JSON
    public var categoryId: String?
    public var parentTaskId: String?
    public var dueDate: String?
    public var dueTime: String?
    public var reminderAt: String?
    public var duration: Int?
    public var priority: String?
    public var difficulty: String?
    public var isImportant: Bool
    public var recurrence: JSON
    public var seriesId: String?
    public var seriesEndedAt: JSON

    public init(id: String, title: String, notes: JSON = .null, categoryId: String? = nil, parentTaskId: String? = nil,
                dueDate: String? = nil, dueTime: String? = nil, reminderAt: String? = nil, duration: Int? = nil, priority: String? = nil,
                difficulty: String? = nil, isImportant: Bool = false, recurrence: JSON = .null,
                seriesId: String? = nil, seriesEndedAt: JSON = .null) {
        self.id = id; self.title = title; self.notes = notes; self.categoryId = categoryId
        self.parentTaskId = parentTaskId; self.dueDate = dueDate; self.dueTime = dueTime
        self.reminderAt = reminderAt
        self.duration = duration; self.priority = priority; self.difficulty = difficulty
        self.isImportant = isImportant; self.recurrence = recurrence; self.seriesId = seriesId
        self.seriesEndedAt = seriesEndedAt
    }
}

/// The slice of a sibling row the guards need.
public struct SeriesRow: Equatable, Sendable {
    public var id: String
    public var dueDate: String?
    public var isCompleted: Bool
    public var isArchived: Bool

    public init(id: String, dueDate: String?, isCompleted: Bool, isArchived: Bool) {
        self.id = id; self.dueDate = dueDate; self.isCompleted = isCompleted; self.isArchived = isArchived
    }
}

/// What the successor row copies from its anchor (`successorFields`). `seriesId` is nil for a legacy row.
public struct SuccessorFields: Equatable, Sendable {
    public var title: String
    public var notes: JSON
    public var categoryId: String?
    public var parentTaskId: String?
    public var dueDate: String
    public var dueTime: String?
    public var reminderAt: String?
    public var duration: Int?
    public var priority: String?
    public var difficulty: String?
    public var isImportant: Bool
    public var recurrence: JSON
    public var seriesId: String?
}

public enum SuccessorDecision: Equatable, Sendable {
    case spawn(nextDueDate: String, fields: SuccessorFields, id: String?)
    case skip(reason: String, nextDueDate: String?)
}

/// The next instance's reminder (`carryReminder`): as many calendar days from its due date as this one's
/// was from its own, at the same wall-clock time. With no due date to measure from, it lands on the next one.
public func carryReminder(_ reminderAt: String?, dueDate: String?, nextDueDate: String, calendar: Calendar) -> String? {
    guard let at = reminderAt.flatMap(ServerDate.parse) else { return nil }
    func day(_ s: String) -> Date? {
        let p = s.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))
    }
    guard let next = day(nextDueDate) else { return nil }
    let from = calendar.startOfDay(for: dueDate.flatMap(day) ?? at)
    let days = calendar.dateComponents([.day], from: from, to: next).day ?? 0
    return calendar.date(byAdding: .day, value: days, to: at).map { TaskRegisters.iso($0) }
}

public func successorFields(_ before: SuccessorSource, nextDueDate: String, calendar: Calendar) -> SuccessorFields {
    SuccessorFields(
        title: before.title, notes: before.notes, categoryId: before.categoryId,
        parentTaskId: before.parentTaskId, dueDate: nextDueDate, dueTime: before.dueTime,
        reminderAt: carryReminder(before.reminderAt, dueDate: before.dueDate, nextDueDate: nextDueDate, calendar: calendar),
        duration: before.duration, priority: before.priority, difficulty: before.difficulty,
        isImportant: before.isImportant, recurrence: before.recurrence, seriesId: before.seriesId)
}

private func truthy(_ j: JSON) -> Bool {
    switch j {
    case .null: return false
    case .bool(let b): return b
    case .number(let n): return n != 0 && !n.isNaN
    case .string(let s): return !s.isEmpty
    case .array, .object: return true
    }
}

/// Completed instance in, successor out (or the reason there is none). `rows` are every row of the
/// instance's series (for a legacy row with no series id: every recurring row with the same title); the
/// caller scopes them. The order of the guards is the server's.
public func decideSuccessor(_ before: SuccessorSource, completedAt: Date, rows: [SeriesRow], calc: RecurrenceCalc) -> SuccessorDecision {
    guard truthy(before.recurrence) else { return .skip(reason: "no_recurrence", nextDueDate: nil) }
    if truthy(before.seriesEndedAt) { return .skip(reason: "series_ended", nextDueDate: nil) }

    guard let pattern = RecurrencePattern(json: before.recurrence) else {
        return .skip(reason: "no_next_date", nextDueDate: nil)
    }
    guard var nextDueDate = calc.nextDueDate(currentDueDate: before.dueDate, completionDate: completedAt, pattern: pattern) else {
        return .skip(reason: pattern.endDate != nil ? "end_date_passed" : "no_next_date", nextDueDate: nil)
    }

    // One open instance per series: an older overdue copy still open means no further copy.
    if before.seriesId != nil, rows.contains(where: { $0.id != before.id && !$0.isCompleted && !$0.isArchived }) {
        return .skip(reason: "has_open_instance", nextDueDate: nextDueDate)
    }

    func at(_ date: String) -> SeriesRow? { rows.first { $0.dueDate == date && !$0.isArchived } }
    var existing = at(nextDueDate)

    // The next date holds a COMPLETED copy and nothing else is open: step forward to the first date the
    // series has not visited, so it never ends with zero open copies.
    if existing != nil, before.seriesId != nil {
        var i = 0
        while i < 366 {
            i += 1
            guard let occupied = at(nextDueDate) else { existing = nil; break }
            if !occupied.isCompleted { break }
            guard let after = calc.nextDueDate(currentDueDate: nextDueDate, completionDate: completedAt, pattern: pattern),
                  after > nextDueDate else { break }
            nextDueDate = after
        }
    }
    if existing != nil {
        return .skip(reason: before.seriesId != nil ? "exists" : "legacy_guard", nextDueDate: nextDueDate)
    }

    return .spawn(
        nextDueDate: nextDueDate,
        fields: successorFields(before, nextDueDate: nextDueDate, calendar: calc.calendar),
        id: before.seriesId.map { successorId(seriesId: $0, nextDueDate: nextDueDate) })
}

extension SuccessorSource {
    /// From a task's plain values (a record's `recordValues`, or the fixture's `before` object).
    public init(id: String, values v: [Key: JSON]) {
        self.init(
            id: id, title: v["title"]?.stringValue ?? "", notes: v["notes"] ?? .null,
            categoryId: v["categoryId"]?.stringValue, parentTaskId: v["parentTaskId"]?.stringValue,
            dueDate: v["dueDate"]?.stringValue, dueTime: v["dueTime"]?.stringValue, reminderAt: v["reminderAt"]?.stringValue,
            duration: v["duration"]?.safeInt, priority: v["priority"]?.stringValue, difficulty: v["difficulty"]?.stringValue,
            isImportant: v["isImportant"] == .bool(true), recurrence: v["recurrence"] ?? .null,
            seriesId: v["seriesId"]?.stringValue, seriesEndedAt: v["seriesEndedAt"] ?? .null)
    }
}

/// Has the user left the successor exactly as the spawn made it? Copied fields and tags unchanged, nothing attached.
public func isPristineSuccessor(_ before: SuccessorSource, _ successor: SuccessorSource, tagsChangedOrAttached: Bool,
                                calendar: Calendar) -> Bool {
    func second(_ s: String?) -> Int? { s.flatMap(ServerDate.parse).map { Int($0.timeIntervalSince1970.rounded(.down)) } }
    let carried = carryReminder(before.reminderAt, dueDate: before.dueDate, nextDueDate: successor.dueDate ?? "", calendar: calendar)
    return successor.title == before.title
        && successor.categoryId == before.categoryId
        && successor.parentTaskId == before.parentTaskId
        && successor.dueTime == before.dueTime
        && successor.duration == before.duration
        && successor.priority == before.priority
        && successor.difficulty == before.difficulty
        && successor.isImportant == before.isImportant
        && successor.notes == before.notes
        && second(successor.reminderAt) == second(carried)
        && !tagsChangedOrAttached
}

/// A copy the next instance gets of one task under the finished one.
public struct CarriedSubtask: Equatable, Sendable {
    public var sourceId: String
    public var source: [Key: JSON]
    public var id: String
    public var parentTaskId: String
    public var dueDate: String?
    public var reminderAt: String?
}

/// `carriedSubtasks` of the web: every task under the finished one, at any depth, parents first. Dates and
/// reminders move by as many days as the task did; the id follows from the new parent and the source, so
/// two devices make the same records. Of a repeating subtask's copies only the latest is carried.
public func carriedSubtasks(
    of beforeId: String, dueDate: String?, rows: [(id: String, value: [Key: JSON])], nextDueDate: String,
    completedAt: Date, successorParentId: String, calendar: Calendar
) -> [CarriedSubtask] {
    func day(_ s: String) -> Date? {
        let p = s.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))
    }
    func text(_ date: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }
    guard let next = day(nextDueDate) else { return [] }
    let from = dueDate.flatMap(day) ?? calendar.startOfDay(for: completedAt)
    let days = calendar.dateComponents([.day], from: from, to: next).day ?? 0
    func moved(_ date: Date) -> Date? { calendar.date(byAdding: .day, value: days, to: date) }

    var out: [CarriedSubtask] = []
    var queue: [(from: String, to: String)] = [(beforeId, successorParentId)]
    var seen: Set<String> = [beforeId]
    var n = 0
    while n < queue.count {
        let (parent, copyParent) = queue[n]
        n += 1
        var series = Set<String>()
        let kept = rows
            .filter { $0.value["parentTaskId"]?.stringValue == parent && $0.value["isArchived"] != .bool(true) && !seen.contains($0.id) }
            .sorted {
                let a = $0.value["dueDate"]?.stringValue ?? "", b = $1.value["dueDate"]?.stringValue ?? ""
                return a == b ? $0.id < $1.id : a > b
            }
            .filter { $0.value["seriesId"]?.stringValue.map { series.insert($0).inserted } ?? true }
            .sorted {
                let a = $0.value["sortOrder"]?.numberValue ?? 0, b = $1.value["sortOrder"]?.numberValue ?? 0
                return a == b ? $0.id < $1.id : a < b
            }
        for row in kept {
            let id = successorId(seriesId: copyParent, nextDueDate: row.id)
            out.append(CarriedSubtask(
                sourceId: row.id, source: row.value, id: id, parentTaskId: copyParent,
                dueDate: row.value["dueDate"]?.stringValue.flatMap(day).flatMap(moved).map(text),
                reminderAt: row.value["reminderAt"]?.stringValue.flatMap(ServerDate.parse).flatMap(moved).map { TaskRegisters.iso($0) }))
            seen.insert(row.id)
            queue.append((row.id, id))
        }
    }
    return out
}

/// Is this copy still as the spawn made it, not ticked or edited? Tags are compared by the caller.
public func isPristineCarriedSubtask(_ c: CarriedSubtask, _ copy: [Key: JSON]) -> Bool {
    func second(_ s: String?) -> Int? { s.flatMap(ServerDate.parse).map { Int($0.timeIntervalSince1970.rounded(.down)) } }
    let s = c.source
    let same = ["title", "categoryId", "dueTime", "duration", "priority", "difficulty", "isImportant", "notes"]
        .allSatisfy { (copy[Key($0)] ?? .null) == (s[Key($0)] ?? .null) }
    return same && copy["isCompleted"] != .bool(true) && copy["isArchived"] != .bool(true)
        && copy["parentTaskId"]?.stringValue == c.parentTaskId
        && copy["dueDate"]?.stringValue == c.dueDate
        && second(copy["reminderAt"]?.stringValue) == second(c.reminderAt)
}

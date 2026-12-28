import Foundation
import DevsyncCore

/// Restore a backup file into a device library: the web's `restoreBackupLocal` (src/lib/localdb/device/restore.ts).
///
///  - only what the library does not hold is added; a row that is there is left as it is, so restoring a file
///    twice changes nothing the second time, and nothing is ever deleted;
///  - an open repeating task whose series already has an open one is skipped, so a series never doubles;
///  - a subtask whose parent is neither in the file nor in the library is skipped.
public enum DeviceRestore {
    public struct Summary: Equatable, Sendable {
        public var tasks = 0, categories = 0, tags = 0
        public var alreadyThere = 0, skipped = 0
        /// Tasks of the file that are archived here now (the phone's "delete"), so no list shows them.
        public var archived = 0

        public init(tasks: Int = 0, categories: Int = 0, tags: Int = 0, alreadyThere: Int = 0, skipped: Int = 0, archived: Int = 0) {
            self.tasks = tasks
            self.categories = categories
            self.tags = tags
            self.alreadyThere = alreadyThere
            self.skipped = skipped
            self.archived = archived
        }

        public var text: String {
            func n(_ count: Int, _ word: String) -> String { "\(count) \(word)\(count == 1 ? "" : "s")" }
            var out = tasks + categories + tags == 0
                ? (archived == 0 ? "Nothing to add: everything in the file is already here." : "Nothing new to add.")
                : "Added \(n(tasks, "task")), \(n(categories, "list")) and \(n(tags, "tag"))."
            if skipped > 0 { out += " \(n(skipped, "item")) in the file could not be restored." }
            if archived > 0 {
                out += " \(n(archived, "task")) in the file \(archived == 1 ? "is" : "are") deleted or archived, so not in your lists. To bring one back, open Browse, then Archived."
            }
            return out
        }
    }

    public enum Failure: Error, Equatable, LocalizedError {
        case notABackup
        case newerVersion

        public var errorDescription: String? {
            switch self {
            case .notABackup: return "This is not a Tallyx backup file. Choose a file named tallyx-backup, ending in .json."
            case .newerVersion: return "This backup was made by a newer Tallyx. Update the app, then restore it again."
            }
        }
    }

    /// The writes that add what `data` holds and `state` does not.
    public static func plan(_ data: Data, into state: State, now: Date = Date(), newId: () -> String = { UUID().uuidString.lowercased() }) throws -> (ops: [Op], summary: Summary) {
        guard let file = try? JSON.parse(data), file["type"]?.stringValue == "tallyx-backup",
              let version = file["version"]?.numberValue, version >= 1,
              let tasks = file["tasks"]?.arrayValue, let categories = file["categories"]?.arrayValue,
              let tags = file["tags"]?.arrayValue else { throw Failure.notABackup }
        guard version <= 2 else { throw Failure.newerVersion }

        let reader = StateReader(state)
        var ops: [Op] = []
        var summary = Summary()
        let stamp = JSON.string(TaskRegisters.iso(now))

        func str(_ v: JSON?) -> String? { v?.stringValue.flatMap { $0.isEmpty ? nil : $0 } }
        func text(_ v: JSON?) -> JSON { str(v).map { .string($0) } ?? .null }
        func number(_ v: JSON?) -> JSON { v?.numberValue.map { .number($0) } ?? .null }
        func bool(_ v: JSON?) -> Bool { v?.boolValue == true || v?.numberValue == 1 || v?.stringValue == "true" }
        /// A file's time, capped at now: one written by a wrong clock must not win every later merge.
        func notAfterNow(_ v: JSON?) -> JSON {
            guard let s = str(v), let at = ServerDate.parse(s), at < now else { return stamp }
            return .string(s)
        }
        /// A value an old backup kept as JSON text.
        func object(_ v: JSON?) -> JSON {
            guard let v, v != .null else { return .null }
            if let s = v.stringValue { return (try? JSON.parse(Data(s.utf8))) ?? .null }
            return v
        }
        /// Rows that have an id and a name, by id.
        func rows(_ list: [JSON], _ name: Key) -> [String: JSON] {
            var out: [String: JSON] = [:]
            for row in list {
                guard let id = str(row["id"]), isName(id), str(row[name]) != nil, out[id] == nil else { summary.skipped += 1; continue }
                out[id] = row
            }
            return out
        }

        // Lists, parents first.
        let catRows = rows(categories, "name")
        var placedCategories: [String: Bool] = [:]
        func placeCategory(_ id: String, _ stack: inout Set<String>) -> Bool {
            if let done = placedCategories[id] { return done }
            let here = reader.visible(TallyxSchema.categories, id)
            guard let row = catRows[id] else { return here }
            if stack.contains(id) { return false }  // a parent cycle: the member that closes it becomes a root
            stack.insert(id)
            let parent = str(row["parentId"]).flatMap { placeCategory($0, &stack) ? $0 : nil }
            if here {
                summary.alreadyThere += 1
            } else {
                ops.append(.create(coll: TallyxSchema.categories, id: Key(id), fields: [
                    "name": row["name"]!, "color": .string(str(row["color"]) ?? "#6366f1"), "icon": text(row["icon"]),
                    "parentId": parent.map { .string($0) } ?? .null, "sortOrder": .number(row["sortOrder"]?.numberValue ?? 0),
                    "createdAt": str(row["createdAt"]).map { .string($0) } ?? stamp,
                    "updatedAt": notAfterNow(row["updatedAt"]),
                ]))
                summary.categories += 1
            }
            placedCategories[id] = true
            return true
        }
        for id in catRows.keys.sorted() { var stack = Set<String>(); _ = placeCategory(id, &stack) }

        let tagRows = rows(tags, "name")
        for id in tagRows.keys.sorted() {
            if reader.visible(TallyxSchema.tags, id) { summary.alreadyThere += 1; continue }
            let row = tagRows[id]!
            ops.append(.create(coll: TallyxSchema.tags, id: Key(id), fields: [
                "name": row["name"]!, "color": .string(str(row["color"]) ?? "#10b981"),
                "createdAt": str(row["createdAt"]).map { .string($0) } ?? stamp,
            ]))
            summary.tags += 1
        }

        // Tasks, parents first.
        let taskRows = rows(tasks, "title")
        func isOpen(_ v: [Key: JSON]) -> Bool { !bool(v["isCompleted"]) && !bool(v["isArchived"]) }
        var openSeries: Set<String> = []
        for (id, _) in state.colls[TallyxSchema.tasks] ?? [:] {
            guard let row = TaskRegisters.row(coll: TallyxSchema.tasks, id: id.value, reader: reader),
                  isOpen(row), let series = str(row["seriesId"]) else { continue }
            openSeries.insert(series)
        }
        var done: [String: Bool] = [:]
        func place(_ id: String, _ stack: inout Set<String>) -> Bool {
            if let d = done[id] { return d }
            let held = TaskRegisters.row(coll: TallyxSchema.tasks, id: id, reader: reader)
            let here = held != nil
            guard let row = taskRows[id] else { return here }
            if stack.contains(id) { return false }
            stack.insert(id)
            let parent = str(row["parentTaskId"])
            if let parent, !place(parent, &stack) {
                summary.skipped += 1
                done[id] = false
                return false
            }
            if here {
                summary.alreadyThere += 1
                if bool(held?["isArchived"]) { summary.archived += 1 }
                done[id] = true
                return true
            }
            let recurrence = object(row["recurrence"])
            let series = str(row["seriesId"]) ?? (recurrence == .null ? nil : "ser_" + newId())
            let completed = bool(row["isCompleted"]), archived = bool(row["isArchived"])
            if recurrence != .null, let series, !completed, !archived, !openSeries.insert(series).inserted {
                summary.skipped += 1
                done[id] = false
                return false
            }
            var category = str(row["categoryId"])
            if let c = category, !reader.visible(TallyxSchema.categories, c), placedCategories[c] != true { category = nil }
            let priority = str(row["priority"]).flatMap { ["high", "medium", "low", "none"].contains($0) ? $0 : nil } ?? "none"
            let notes = row["notes"].flatMap { $0 == .string("") ? nil : $0 } ?? .null
            var fields: [Key: JSON] = [
                "title": row["title"]!, "notes": notes,
                "categoryId": category.map { .string($0) } ?? .null,
                "parentTaskId": parent.map { .string($0) } ?? .null,
                "priority": .string(priority),
                "difficulty": str(row["difficulty"]).flatMap { ["easy", "medium", "hard"].contains($0) ? .string($0) : nil } ?? .null,
                "duration": number(row["duration"]),
                "isImportant": .bool(bool(row["isImportant"])),
                "reminderAt": text(row["reminderAt"]),
                "sortOrder": .number(row["sortOrder"]?.numberValue ?? 0),
                "dueDate": str(row["dueDate"]).map { .string(String($0.prefix(10))) } ?? .null,
                "dueTime": text(row["dueTime"]),
                "isCompleted": .bool(completed), "completedAt": text(row["completedAt"]),
                "isArchived": .bool(archived), "archivedAt": text(row["archivedAt"]),
                "recurrence": recurrence, "seriesId": series.map { .string($0) } ?? .null,
                "seriesEndedAt": text(row["seriesEndedAt"]),
                "subtaskSettings": object(row["subtaskSettings"]),
                "createdAt": str(row["createdAt"]).map { .string($0) } ?? stamp,
                    "updatedAt": notAfterNow(row["updatedAt"]),
            ]
            let wanted = Set((row["tagIds"]?.arrayValue ?? []).compactMap { str($0) }
                .filter { reader.visible(TallyxSchema.tags, $0) || tagRows[$0] != nil })
            // A task deleted here keeps its old tag registers: clear the ones the file does not have.
            for name in (reader.rec(TallyxSchema.tasks, id)?.fields ?? [:]).keys where name.value.hasPrefix(TallyxSchema.tagPrefix) {
                fields[name] = .bool(false)
            }
            for tag in wanted { fields[TallyxSchema.tagRegister(tag)] = .bool(true) }
            fields[TallyxSchema.asOf] = fields["updatedAt"]
            ops.append(.create(coll: TallyxSchema.tasks, id: Key(id), fields: fields))
            summary.tasks += 1
            if archived { summary.archived += 1 }
            done[id] = true
            return true
        }
        for id in taskRows.keys.sorted() { var stack = Set<String>(); _ = place(id, &stack) }
        return (ops, summary)
    }
}

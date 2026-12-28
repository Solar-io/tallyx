import Foundation
import SwiftData

/// Records -> SwiftData entities (D_DESIGN 4.3). The entities are a pure projection of the synced
/// state: every one can be rebuilt from the `DSRecordEntity` rows, and nothing materialised here is
/// ever written back (spec 5.5). THIS FILE MUST NEVER IMPORT THE SPAWNER (`Recurrence/Successor`): a
/// completion that arrives from another device is only a record. The device that completed the task
/// already wrote the successor as its own record, and it reaches this device as an ordinary record, so
/// the receiving device can neither spawn nor retract.
@MainActor
struct Materializer {
    let context: ModelContext
    let calendar: Calendar

    func materialise(state: State, keys: [(coll: Key, id: Key)]) throws {
        let reader = StateReader(state)
        let catIds = keys.filter { $0.coll == TallyxSchema.categories }.map { $0.id.value }
        let tagIds = keys.filter { $0.coll == TallyxSchema.tags }.map { $0.id.value }
        let taskIds = keys.filter { $0.coll == TallyxSchema.tasks }.map { $0.id.value }

        var categories = Dictionary(uniqueKeysWithValues: try context.fetch(FetchDescriptor<CategoryEntity>()).map { ($0.id, $0) })
        var tags = Dictionary(uniqueKeysWithValues: try context.fetch(FetchDescriptor<TagEntity>()).map { ($0.id, $0) })

        for id in catIds {
            if let row = TaskRegisters.row(coll: TallyxSchema.categories, id: id, reader: reader) {
                let e = categories[id] ?? { let n = CategoryEntity(id: id, name: "", syncStatus: .synced); context.insert(n); categories[id] = n; return n }()
                apply(row, to: e)
            } else if let e = categories.removeValue(forKey: id) {
                context.delete(e)
            }
        }
        for id in tagIds {
            if let row = TaskRegisters.row(coll: TallyxSchema.tags, id: id, reader: reader) {
                let e = tags[id] ?? { let n = TagEntity(id: id, name: "", syncStatus: .synced); context.insert(n); tags[id] = n; return n }()
                apply(row, to: e)
            } else if let e = tags.removeValue(forKey: id) {
                context.delete(e)
            }
        }

        var tasks: [String: TaskEntity] = [:]
        if !taskIds.isEmpty {
            let wanted = taskIds
            for t in try context.fetch(FetchDescriptor<TaskEntity>(predicate: #Predicate { wanted.contains($0.id) })) { tasks[t.id] = t }
        }
        for id in taskIds {
            if let row = TaskRegisters.row(coll: TallyxSchema.tasks, id: id, reader: reader) {
                let e = tasks[id] ?? { let n = TaskEntity(id: id, title: "", syncStatus: .synced); context.insert(n); return n }()
                apply(row, to: e, categories: categories, tags: tags)
            } else if let e = tasks[id] {
                context.delete(e)
            }
        }
    }

    // MARK: row -> entity

    private func apply(_ r: RowJSON, to e: CategoryEntity) {
        set(e, \.name, r["name"]?.stringValue ?? "")
        set(e, \.color, r["color"]?.stringValue)
        set(e, \.icon, r["icon"]?.stringValue)
        set(e, \.sortOrder, r["sortOrder"]?.numberValue ?? 0)
        set(e, \.parentId, r["parentId"]?.stringValue)
        set(e, \.createdAt, date(r["createdAt"]))
        set(e, \.updatedAt, date(r["updatedAt"]))
        set(e, \.syncStatusRaw, SyncStatus.synced.rawValue)
    }

    private func apply(_ r: RowJSON, to e: TagEntity) {
        set(e, \.name, r["name"]?.stringValue ?? "")
        set(e, \.color, r["color"]?.stringValue)
        set(e, \.createdAt, date(r["createdAt"]))
        set(e, \.updatedAt, date(r["createdAt"]))
        set(e, \.syncStatusRaw, SyncStatus.synced.rawValue)
    }

    private func apply(_ r: RowJSON, to e: TaskEntity, categories: [String: CategoryEntity], tags: [String: TagEntity]) {
        set(e, \.title, r["title"]?.stringValue ?? "")
        set(e, \.notes, notesPlainText(r["notes"]))
        set(e, \.dueDate, localDate(r["dueDate"]?.stringValue))
        set(e, \.dueTime, r["dueTime"]?.stringValue)
        set(e, \.reminderAt, r["reminderAt"]?.stringValue.flatMap(ServerDate.parse))
        set(e, \.duration, r["duration"]?.safeInt)
        set(e, \.priority, Priority(rawValue: r["priority"]?.stringValue ?? "") ?? .none)
        set(e, \.difficulty, r["difficulty"]?.stringValue.flatMap(Difficulty.init(rawValue:)))
        set(e, \.isImportant, r["isImportant"]?.boolValue ?? false)
        set(e, \.isCompleted, r["isCompleted"]?.boolValue ?? false)
        set(e, \.completedAt, r["completedAt"]?.stringValue.flatMap(ServerDate.parse))
        set(e, \.isArchived, r["isArchived"]?.boolValue ?? false)
        set(e, \.archivedAt, r["archivedAt"]?.stringValue.flatMap(ServerDate.parse))
        set(e, \.sortOrder, r["sortOrder"]?.numberValue ?? 0)
        set(e, \.parentTaskId, r["parentTaskId"]?.stringValue)
        set(e, \.recurrence, recurrenceText(r["recurrence"]))
        set(e, \.createdAt, date(r["createdAt"]))
        set(e, \.updatedAt, date(r["updatedAt"]))
        set(e, \.syncStatusRaw, SyncStatus.synced.rawValue)

        let cat = r["categoryId"]?.stringValue.flatMap { categories[$0] }
        if e.category?.id != cat?.id { e.category = cat }
        let wanted = (r["tagIds"]?.arrayValue ?? []).compactMap { $0.stringValue }.compactMap { tags[$0] }
        if Set(e.tags.map(\.id)) != Set(wanted.map(\.id)) { e.tags = wanted }
    }

    // MARK: value conversions

    private func set<E: AnyObject, T: Equatable>(_ e: E, _ kp: ReferenceWritableKeyPath<E, T>, _ v: T) {
        if e[keyPath: kp] != v { e[keyPath: kp] = v }
    }

    private func date(_ j: JSON?) -> Date {
        j?.stringValue.flatMap(ServerDate.parse) ?? Date(timeIntervalSince1970: 0)
    }

    /// `YYYY-MM-DD` as the local midnight of that day (the web's due date is a calendar date).
    func localDate(_ s: String?) -> Date? {
        guard let s else { return nil }
        let p = s.split(separator: "-", omittingEmptySubsequences: false).compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))
    }
}

/// `TaskEntity.recurrence` for a rule register; nil when there is no rule.
func recurrenceText(_ j: JSON?) -> String? {
    guard let j, j.objectValue != nil else { return nil }
    return canonicalJson(j)
}

/// The words of a note register: a plain string (iPhone) or a Lexical object (web).
func notesPlainText(_ j: JSON?) -> String? {
    guard let j else { return nil }
    switch j {
    case .null: return nil
    case .string(let s): return plainTextFromLexical(s)
    default: return plainTextFromLexical(foundation(j))
    }
}

private func foundation(_ j: JSON) -> Any {
    switch j {
    case .null: return NSNull()
    case .bool(let b): return b
    case .number(let n): return n
    case .string(let s): return s
    case .array(let a): return a.map(foundation)
    case .object(let o): return Dictionary(uniqueKeysWithValues: o.map { ($0.key.value, foundation($0.value)) })
    }
}

/// Roughly the size of a value on the wire.
func jsonLength(_ j: JSON) -> Int {
    let data = try? JSONSerialization.data(withJSONObject: foundation(j), options: .fragmentsAllowed)
    return data?.count ?? 0
}

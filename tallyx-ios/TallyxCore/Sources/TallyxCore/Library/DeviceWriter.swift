import Foundation
import SwiftData

/// Device mode: the library lives on this device and never touches a server. Each call becomes devsync
/// `Op`s carrying ONLY the registers that changed (diffed against the record's current projection) and
/// one `engine.write(ops)`. An edit never writes `alive`: that is the delete-wins rule (the schema has
/// no `editRevives`). The completing device also writes the recurrence successor in the same write.
///
/// Built only by `LibraryRegistry` for `.device`; it holds no sync or network dependency, and no
/// `AuthManager` / `SupabaseClient` / `APIClient` is reachable from here.
///
/// The engine is the real devsync `Engine` (through `EngineAdapter`); this class only uses
/// `DeviceEngine.write` and `currentState`.
@MainActor
public final class DeviceWriter: LibraryWriter {
    private let engine: DeviceEngine
    private let wipe: () async throws -> Void
    private let calendar: Calendar
    private let now: () -> Date
    private let newId: () -> String

    public init(
        engine: DeviceEngine,
        wipe: @escaping () async throws -> Void,
        calendar: Calendar = .current,
        now: @escaping () -> Date = { Date() },
        newId: @escaping () -> String = { UUID().uuidString.lowercased() }
    ) {
        self.engine = engine
        self.wipe = wipe
        self.calendar = calendar
        self.now = now
        self.newId = newId
    }

    /// The device library over its own SwiftData store and a transport-less engine. The app builds its
    /// writer through `DeviceLibraryRuntime`, which owns the one engine that also syncs.
    public convenience init(context: ModelContext, calendar: Calendar = .current) {
        let store = SwiftDataDevsyncStore(context: context, calendar: calendar)
        let holder = EngineHolder { try await Engine(store: store, schema: TallyxSchema.schema, onEvent: { _ in }) }
        self.init(engine: EngineAdapter(holder), wipe: { await holder.reset(); try store.wipe() }, calendar: calendar)
    }

    // MARK: Tasks

    public func createTask(_ draft: TaskDraft) async throws -> String {
        let state = try await engine.currentState()
        let reader = StateReader(state)
        if let c = draft.categoryId, !c.isEmpty, !reader.visible(TallyxSchema.categories, c) { throw LibraryWriterError.notFound(c) }
        for t in draft.tagIds where !reader.visible(TallyxSchema.tags, t) { throw LibraryWriterError.notFound(t) }

        let id = newId()
        let stamp = TaskRegisters.iso(now())
        var f: [Key: JSON] = [
            "title": .string(draft.title),
            "notes": draft.notes.map { .string($0) } ?? .null,
            "categoryId": json(draft.categoryId?.isEmpty == false ? draft.categoryId : nil),
            "parentTaskId": .null,
            "priority": .string(draft.priority.rawValue),
            "difficulty": json(draft.difficulty?.rawValue),
            "duration": draft.duration.map { .number(Double($0)) } ?? .null,
            "isImportant": .bool(draft.isImportant),
            "reminderAt": draft.reminderAt.map { .string(TaskRegisters.iso($0)) } ?? .null,
            "sortOrder": .number(0),
            "dueDate": json(draft.dueDate.map(dayString)),
            "dueTime": .null,
            "isCompleted": .bool(false), "completedAt": .null,
            "isArchived": .bool(false), "archivedAt": .null,
            "createdAt": .string(stamp), "updatedAt": .string(stamp),
        ]
        for t in draft.tagIds { f[TallyxSchema.tagRegister(t)] = .bool(true) }
        try await engine.write([.create(coll: TallyxSchema.tasks, id: Key(id), fields: f)])
        return id
    }

    public func updateTask(id: String, _ p: TaskPatch) async throws {
        let state = try await engine.currentState()
        let reader = StateReader(state)
        guard let cur = TaskRegisters.row(coll: TallyxSchema.tasks, id: id, reader: reader) else { throw LibraryWriterError.notFound(id) }

        var f: [Key: JSON] = [:]
        func put(_ k: String, _ new: JSON) { if (cur[Key(k)] ?? .null) != new { f[Key(k)] = new } }
        if let v = p.title { put("title", .string(v)) }
        if let v = p.notes { put("notes", json(v)) }
        if let v = p.dueDate { put("dueDate", json(v.map(dayString))) }
        if let v = p.dueTime { put("dueTime", json(v)) }
        if let v = p.reminderAt { put("reminderAt", json(v.map { TaskRegisters.iso($0) })) }
        if let v = p.duration { put("duration", v.map { .number(Double($0)) } ?? .null) }
        if let v = p.priority { put("priority", .string(v.rawValue)) }
        if let v = p.difficulty { put("difficulty", json(v?.rawValue)) }
        if let v = p.isImportant { put("isImportant", .bool(v)) }
        if let v = p.categoryId {
            if let c = v, !c.isEmpty, !reader.visible(TallyxSchema.categories, c) { throw LibraryWriterError.notFound(c) }
            put("categoryId", json(v?.isEmpty == false ? v : nil))
        }
        if let ids = p.tagIds {
            for t in ids where !reader.visible(TallyxSchema.tags, t) { throw LibraryWriterError.notFound(t) }
            let have = Set((cur["tagIds"]?.arrayValue ?? []).compactMap { $0.stringValue })
            let want = Set(ids)
            for t in want.subtracting(have) { f[TallyxSchema.tagRegister(t)] = .bool(true) }
            for t in have.subtracting(want) { f[TallyxSchema.tagRegister(t)] = .bool(false) }
        }

        var extra: [Op] = []
        let arrived = p.arrived(title: cur["title"]?.stringValue ?? "", notes: notesPlainText(cur["notes"]) ?? "")
        if arrived.title != nil || arrived.notes != nil {
            var copy = recordValues(state.colls[TallyxSchema.tasks]?[Key(id)]).filter { KeepBoth.copies($0.key) }
            copy["title"] = .string((arrived.title ?? p.title ?? cur["title"]?.stringValue ?? "") + KeepBoth.suffix)
            if let n = arrived.notes { copy["notes"] = .string(n) } else if let n = p.notes { copy["notes"] = json(n) }
            extra.append(.create(coll: TallyxSchema.tasks, id: Key(newId()), fields: copy))
        }
        if let done = p.isCompleted {
            let c = try completion(id: id, done: done, state: state)
            for (k, v) in c.fields { f[k] = v }
            extra += c.ops
        }
        guard !f.isEmpty || !extra.isEmpty else { return }
        f["updatedAt"] = .string(TaskRegisters.iso(now()))
        let versions = KeepBoth.versionFields(state.colls[TallyxSchema.tasks]?[Key(id)], device: try await engine.currentDevice(), edit: f)
        f.merge(versions) { _, new in new }
        try await engine.write([.edit(coll: TallyxSchema.tasks, id: Key(id), fields: f)] + extra)
    }

    public func setCompleted(id: String, _ done: Bool) async throws {
        let state = try await engine.currentState()
        let c = try completion(id: id, done: done, state: state)
        guard !c.fields.isEmpty else { return }
        var f = c.fields
        f["updatedAt"] = .string(TaskRegisters.iso(now()))
        try await engine.write([.edit(coll: TallyxSchema.tasks, id: Key(id), fields: f)] + c.ops)
    }

    public func archiveTask(id: String) async throws {
        let state = try await engine.currentState()
        guard let cur = TaskRegisters.row(coll: TallyxSchema.tasks, id: id, reader: StateReader(state)) else { throw LibraryWriterError.notFound(id) }
        guard cur["isArchived"] != .bool(true) else { return }
        let stamp = TaskRegisters.iso(now())
        try await engine.write([.edit(coll: TallyxSchema.tasks, id: Key(id), fields: [
            "isArchived": .bool(true), "archivedAt": .string(stamp), "updatedAt": .string(stamp),
        ])])
    }

    public func unarchiveTask(id: String) async throws {
        let state = try await engine.currentState()
        guard let cur = TaskRegisters.row(coll: TallyxSchema.tasks, id: id, reader: StateReader(state)) else { throw LibraryWriterError.notFound(id) }
        guard cur["isArchived"] == .bool(true) else { return }
        try await engine.write([.edit(coll: TallyxSchema.tasks, id: Key(id), fields: [
            "isArchived": .bool(false), "archivedAt": .null, "updatedAt": .string(TaskRegisters.iso(now())),
        ])])
    }

    /// Add the copies that what other devices sent calls for: texts written apart (`KeepBoth`) and edits
    /// that a delete had not seen (`KeptEdits`).
    public func keepBothTexts() async throws {
        let state = try await engine.currentState()
        let ops = KeepBoth.missingCopies(state) + KeptEdits.missingCopies(state)
        if !ops.isEmpty { try await engine.write(ops) }
    }

    // MARK: Categories and tags

    public func createCategory(_ draft: CategoryDraft) async throws -> String {
        let state = try await engine.currentState()
        if let p = draft.parentId, !p.isEmpty, !StateReader(state).visible(TallyxSchema.categories, p) { throw LibraryWriterError.notFound(p) }
        let id = newId()
        let stamp = TaskRegisters.iso(now())
        try await engine.write([.create(coll: TallyxSchema.categories, id: Key(id), fields: [
            "name": .string(draft.name),
            "color": json(draft.color), "icon": json(draft.icon),
            "parentId": json(draft.parentId?.isEmpty == false ? draft.parentId : nil),
            "sortOrder": .number(0),
            "createdAt": .string(stamp), "updatedAt": .string(stamp),
        ])])
        return id
    }

    public func updateCategory(id: String, _ p: CategoryPatch) async throws {
        let state = try await engine.currentState()
        let reader = StateReader(state)
        guard let cur = TaskRegisters.row(coll: TallyxSchema.categories, id: id, reader: reader) else { throw LibraryWriterError.notFound(id) }
        var f: [Key: JSON] = [:]
        func put(_ k: String, _ new: JSON) { if (cur[Key(k)] ?? .null) != new { f[Key(k)] = new } }
        if let v = p.name { put("name", .string(v)) }
        if let v = p.color { put("color", json(v)) }
        if let v = p.icon { put("icon", json(v)) }
        if let v = p.parentId {
            if let c = v, !c.isEmpty, !reader.visible(TallyxSchema.categories, c) { throw LibraryWriterError.notFound(c) }
            put("parentId", json(v?.isEmpty == false ? v : nil))
        }
        guard !f.isEmpty else { return }
        f["updatedAt"] = .string(TaskRegisters.iso(now()))
        try await engine.write([.edit(coll: TallyxSchema.categories, id: Key(id), fields: f)])
    }

    /// `alive = false`: the category leaves every device; its tasks lose the category on materialise.
    public func deleteCategory(id: String) async throws {
        let state = try await engine.currentState()
        guard StateReader(state).visible(TallyxSchema.categories, id) else { throw LibraryWriterError.notFound(id) }
        try await engine.write(KeptEdits.deleting([(TallyxSchema.categories, Key(id))], in: state))
    }

    public func createTag(_ draft: TagDraft) async throws -> String {
        let id = newId()
        try await engine.write([.create(coll: TallyxSchema.tags, id: Key(id), fields: [
            "name": .string(draft.name), "color": json(draft.color), "createdAt": .string(TaskRegisters.iso(now())),
        ])])
        return id
    }

    /// Removes this device's copy of the library (records, meta, entities). It writes no delete ops:
    /// nothing leaves the device and other devices keep their data.
    public func wipeLocal() async throws { try await wipe() }

    // MARK: Completion and the recurrence successor (D_DESIGN 4.5)

    private struct Completion {
        var fields: [Key: JSON]     // merged into the anchor's edit
        var ops: [Op]               // successor create/restore or retraction
    }

    private func completion(id: String, done: Bool, state: State) throws -> Completion {
        let reader = StateReader(state)
        guard let rec = reader.rec(TallyxSchema.tasks, id), isVisible(rec) else { throw LibraryWriterError.notFound(id) }
        let v = recordValues(rec)
        guard (v["isCompleted"] == .bool(true)) != done else { return Completion(fields: [:], ops: []) }

        let at = now()
        let calc = RecurrenceCalc(calendar: calendar, now: at)
        let fields: [Key: JSON] = ["isCompleted": .bool(done), "completedAt": done ? .string(TaskRegisters.iso(at)) : .null]
        let before = SuccessorSource(id: id, values: v)

        if done {
            var rows = seriesRows(of: before, state: state)
            if let i = rows.firstIndex(where: { $0.id == id }) { rows[i].isCompleted = true }
            guard case .spawn(_, let sf, let wantedId) = decideSuccessor(before, completedAt: at, rows: rows, calc: calc) else {
                return Completion(fields: fields, ops: [])
            }
            // The deterministic id, unless a LIVE row already holds it (an archived copy): then a fresh id,
            // as the server does. A deleted record with that id is revived instead (delete-wins means it
            // stays deleted until a deliberate restore, and completing again is one).
            let taken = wantedId.map { reader.visible(TallyxSchema.tasks, $0) } ?? true
            let successor = (wantedId != nil && !taken) ? wantedId! : "task_" + newId()
            var ops: [Op] = []
            if reader.rec(TallyxSchema.tasks, successor) != nil { ops.append(.restore(coll: TallyxSchema.tasks, id: Key(successor))) }

            let maxSort = (state.colls[TallyxSchema.tasks] ?? [:]).values.filter(isVisible).compactMap { recordValues($0)["sortOrder"]?.numberValue }.max() ?? 0
            let stamp = TaskRegisters.iso(at)
            let sfields: [Key: JSON] = [
                "title": .string(sf.title), "notes": sf.notes,
                "categoryId": json(sf.categoryId), "parentTaskId": json(sf.parentTaskId),
                "dueDate": .string(sf.dueDate), "dueTime": json(sf.dueTime),
                "duration": sf.duration.map { .number(Double($0)) } ?? .null,
                "priority": json(sf.priority), "difficulty": json(sf.difficulty),
                "isImportant": .bool(sf.isImportant),
                "recurrence": sf.recurrence, "seriesId": .string(sf.seriesId ?? "ser_" + newId()), "seriesEndedAt": .null,
                "reminderAt": json(sf.reminderAt), "isCompleted": .bool(false), "completedAt": .null,
                "isArchived": .bool(false), "archivedAt": .null,
                "sortOrder": .number(maxSort + 1000),
                "createdAt": .string(stamp), "updatedAt": .string(stamp),
            ]
            if ops.isEmpty {
                ops.append(.create(coll: TallyxSchema.tasks, id: Key(successor), fields: sfields))
            } else {
                ops.append(.edit(coll: TallyxSchema.tasks, id: Key(successor), fields: sfields))
            }
            return Completion(fields: fields, ops: ops)
        }

        // Un-complete: retract the successor this completion made, only if the user has not touched it.
        guard let seriesId = before.seriesId, let pattern = RecurrencePattern(json: before.recurrence) else {
            return Completion(fields: fields, ops: [])
        }
        let completedAt = v["completedAt"]?.stringValue.flatMap(ServerDate.parse) ?? at
        guard let next = calc.nextDueDate(currentDueDate: before.dueDate, completionDate: completedAt, pattern: pattern) else {
            return Completion(fields: fields, ops: [])
        }
        let wanted = successorId(seriesId: seriesId, nextDueDate: next)
        let rows = seriesRecords(of: before, state: state)
        let open = rows.filter { $0.value["isCompleted"] != .bool(true) && $0.value["isArchived"] != .bool(true) }
        guard let cand = open.first(where: { $0.id == wanted }) ?? open.first(where: { $0.value["dueDate"]?.stringValue == next }) else {
            return Completion(fields: fields, ops: [])
        }
        let hasTags = cand.value.contains { $0.key.value.hasPrefix(TallyxSchema.tagPrefix) && $0.value == .bool(true) }
        guard isPristineSuccessor(before, SuccessorSource(id: cand.id, values: cand.value), hasTagsOrAttachments: hasTags, calendar: calendar) else {
            return Completion(fields: fields, ops: [])
        }
        return Completion(fields: fields, ops: KeptEdits.deleting([(TallyxSchema.tasks, Key(cand.id))], in: state))
    }

    /// The visible task records of the anchor's series; for a legacy row with no series id, the recurring
    /// rows with the same title.
    private func seriesRecords(of before: SuccessorSource, state: State) -> [(id: String, value: [Key: JSON])] {
        var out: [(id: String, value: [Key: JSON])] = []
        for (rid, rec) in state.colls[TallyxSchema.tasks] ?? [:] where isVisible(rec) {
            let v = recordValues(rec)
            let inSeries: Bool
            if let s = before.seriesId { inSeries = v["seriesId"]?.stringValue == s }
            else { inSeries = (v["recurrence"] ?? .null) != .null && v["title"]?.stringValue == before.title }
            if inSeries { out.append((rid.value, v)) }
        }
        return out
    }

    private func seriesRows(of before: SuccessorSource, state: State) -> [SeriesRow] {
        seriesRecords(of: before, state: state).map {
            SeriesRow(id: $0.id, dueDate: $0.value["dueDate"]?.stringValue,
                      isCompleted: $0.value["isCompleted"] == .bool(true), isArchived: $0.value["isArchived"] == .bool(true))
        }
    }

    // MARK: helpers

    private func json(_ s: String?) -> JSON { s.map { .string($0) } ?? .null }

    /// A due date is a calendar date: `YYYY-MM-DD` in the device's calendar.
    private func dayString(_ d: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }
}

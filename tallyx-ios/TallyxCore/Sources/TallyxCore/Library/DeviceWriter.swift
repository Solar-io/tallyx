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
        if let p = draft.parentTaskId, TaskRegisters.row(coll: TallyxSchema.tasks, id: p, reader: reader) == nil { throw LibraryWriterError.notFound(p) }

        let id = newId()
        let stamp = TaskRegisters.iso(now())
        var f: [Key: JSON] = [
            "title": .string(draft.title),
            "notes": draft.notes.map { .string($0) } ?? .null,
            "categoryId": json(draft.categoryId?.isEmpty == false ? draft.categoryId : nil),
            "parentTaskId": json(draft.parentTaskId),
            "priority": .string(draft.priority.rawValue),
            "difficulty": json(draft.difficulty?.rawValue),
            "duration": draft.duration.map { .number(Double($0)) } ?? .null,
            "isImportant": .bool(draft.isImportant),
            "reminderAt": draft.reminderAt.map { .string(TaskRegisters.iso($0)) } ?? .null,
            // lists are in this order on every device: a new task goes last, as on the web
            "sortOrder": .number(maxSortOrder(state) + 1000),
            "dueDate": json(draft.dueDate.map(dayString)),
            "dueTime": json(draft.dueTime),
            "isCompleted": .bool(false), "completedAt": .null,
            "isArchived": .bool(false), "archivedAt": .null,
            "createdAt": .string(stamp), "updatedAt": .string(stamp),
        ]
        for t in draft.tagIds { f[TallyxSchema.tagRegister(t)] = .bool(true) }
        // A repeating task belongs to a series from the start, as on the web and the server.
        if let rule = draft.recurrence {
            f["recurrence"] = rule.json
            f["seriesId"] = .string("ser_" + newId())
            f["seriesEndedAt"] = .null
        }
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
        if let v = p.recurrence.map({ $0?.asPicked.json ?? .null }), v != (cur["recurrence"] ?? .null) {
            // The web's rule (`settleSeries`): a task that repeats is in a series, and switching the repeat off
            // ends the series. Switching it on again takes the end back, or no next copy would be made.
            f["recurrence"] = v
            if v != .null {
                f["seriesId"] = .string(cur["seriesId"]?.stringValue ?? "ser_" + newId())
                f["seriesEndedAt"] = .null
            } else if cur["seriesEndedAt"]?.stringValue == nil {
                f["seriesEndedAt"] = .string(TaskRegisters.iso(now()))
            }
        }
        if let ids = p.tagIds {
            for t in ids where !reader.visible(TallyxSchema.tags, t) { throw LibraryWriterError.notFound(t) }
            let have = Set((cur["tagIds"]?.arrayValue ?? []).compactMap { $0.stringValue })
            let want = Set(ids)
            for t in want.subtracting(have) { f[TallyxSchema.tagRegister(t)] = .bool(true) }
            for t in have.subtracting(want) { f[TallyxSchema.tagRegister(t)] = .bool(false) }
        }

        var extra: [Op] = []
        var generated: [Change] = []
        let arrived = p.arrived(title: cur["title"]?.stringValue ?? "", notes: notesPlainText(cur["notes"]) ?? "")
        if arrived.title != nil || arrived.notes != nil {
            var copy = recordValues(state.colls[TallyxSchema.tasks]?[Key(id)]).filter { KeepBoth.copies($0.key) }
            copy["title"] = .string((arrived.title ?? p.title ?? cur["title"]?.stringValue ?? "") + KeepBoth.suffix)
            if let n = arrived.notes { copy["notes"] = .string(n) } else if let n = p.notes { copy["notes"] = json(n) }
            extra.append(.create(coll: TallyxSchema.tasks, id: Key(newId()), fields: copy))
        }
        if let done = p.isCompleted {
            // The next copy follows the task as this same save leaves it: a repeat switched off makes none.
            let c = try completion(id: id, done: done, state: state, device: try await engine.currentDevice(), edits: f)
            generated = c.generated
            for (k, v) in c.fields { f[k] = v }
            extra += c.ops
        }
        guard !f.isEmpty || !extra.isEmpty else { return }
        f["updatedAt"] = .string(TaskRegisters.iso(now()))
        let versions = KeepBoth.versionFields(state.colls[TallyxSchema.tasks]?[Key(id)], device: try await engine.currentDevice(), edit: f)
        f.merge(versions) { _, new in new }
        try await commit([.edit(coll: TallyxSchema.tasks, id: Key(id), fields: f)] + extra, generated: generated, anchor: id)
    }

    public func setCompleted(id: String, _ done: Bool) async throws {
        let state = try await engine.currentState()
        let c = try completion(id: id, done: done, state: state, device: try await engine.currentDevice())
        guard !c.fields.isEmpty else { return }
        var f = c.fields
        f["updatedAt"] = .string(TaskRegisters.iso(now()))
        try await commit([.edit(coll: TallyxSchema.tasks, id: Key(id), fields: f)] + c.ops, generated: c.generated, anchor: id)
    }

    /// `ops`, and the changes already stamped in generated time, all saved or none. The engine takes one or
    /// the other in a transaction, so with both: a write that only touches the task's `updatedAt` takes a real
    /// stamp from the clock, then one merge holds everything, the ops at that stamp. Dying between the two
    /// leaves only that touch.
    private func commit(_ ops: [Op], generated: [Change], anchor: String) async throws {
        guard !generated.isEmpty else { try await engine.write(ops); return }
        let touch = try await engine.write([.edit(coll: TallyxSchema.tasks, id: Key(anchor), fields: [
            "updatedAt": .string(TaskRegisters.iso(now())),
        ])])
        guard let h = touch.first?.fields["updatedAt"]?.hlc else { throw LibraryWriterError.unavailable }
        var state = try await engine.currentState()
        let device = try await engine.currentDevice()
        var changes = generated
        for op in ops {
            let change = try buildChange(state: state, schema: TallyxSchema.schema, device: device, h: h, op: op, vvSelf: 0)
            mergeChange(&state, change, schema: TallyxSchema.schema)
            changes.append(change)
        }
        try await engine.merge(changes)
    }

    public func archiveTask(id: String) async throws {
        let state = try await engine.currentState()
        guard let cur = TaskRegisters.row(coll: TallyxSchema.tasks, id: id, reader: StateReader(state)) else { throw LibraryWriterError.notFound(id) }
        guard cur["isArchived"] != .bool(true) else { return }
        let stamp = TaskRegisters.iso(now())
        // its subtasks go with it, or they would stay listed under a task that is gone
        let ids = [id] + descendants(of: id, state: state).filter { $0.value["isArchived"] != .bool(true) }.map(\.id)
        try await engine.write(ids.map { .edit(coll: TallyxSchema.tasks, id: Key($0), fields: [
            "isArchived": .bool(true), "archivedAt": .string(stamp), "updatedAt": .string(stamp),
        ]) })
    }

    public func unarchiveTask(id: String) async throws {
        let state = try await engine.currentState()
        guard let cur = TaskRegisters.row(coll: TallyxSchema.tasks, id: id, reader: StateReader(state)) else { throw LibraryWriterError.notFound(id) }
        guard cur["isArchived"] == .bool(true) else { return }
        // and back come the subtasks that were deleted with it, not ones deleted before
        let with = descendants(of: id, state: state)
            .filter { $0.value["isArchived"] == .bool(true) && $0.value["archivedAt"] == cur["archivedAt"] }
        let stamp = TaskRegisters.iso(now())
        try await engine.write(([id] + with.map(\.id)).map { .edit(coll: TallyxSchema.tasks, id: Key($0), fields: [
            "isArchived": .bool(false), "archivedAt": .null, "updatedAt": .string(stamp),
        ]) })
    }

    /// Add the copies that what other devices sent calls for: texts written apart (`KeepBoth`) and edits
    /// that a delete had not seen (`KeptEdits`).
    public func keepBothTexts() async throws {
        let state = try await engine.currentState()
        let changes = KeepBoth.missingCopies(state) + KeptEdits.missingCopies(state)
        if !changes.isEmpty { try await engine.merge(changes) }
    }

    // MARK: Restore

    /// Add what a backup file holds and this library does not, in one write (`DeviceRestore`).
    public func restore(backup data: Data) async throws -> DeviceRestore.Summary {
        let plan = try DeviceRestore.plan(data, into: try await engine.currentState(), now: now(), newId: newId)
        if !plan.ops.isEmpty { try await engine.write(plan.ops) }
        return plan.summary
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
        var ops: [Op]               // the rest, and a successor made again after a person deleted it
        var generated: [Change] = [] // successor made or retracted, already stamped (`KeptEdits`)
    }

    private func completion(id: String, done: Bool, state: State, device: String, edits: [Key: JSON] = [:]) throws -> Completion {
        let reader = StateReader(state)
        guard let rec = reader.rec(TallyxSchema.tasks, id), isVisible(rec) else { throw LibraryWriterError.notFound(id) }
        let v = done ? recordValues(rec).merging(edits) { _, edited in edited } : recordValues(rec)
        guard (v["isCompleted"] == .bool(true)) != done else { return Completion(fields: [:], ops: []) }

        let at = now()
        let calc = RecurrenceCalc(calendar: calendar, now: at)
        var fields: [Key: JSON] = ["isCompleted": .bool(done), "completedAt": done ? .string(TaskRegisters.iso(at)) : .null]
        let before = SuccessorSource(id: id, values: v)

        // A finished task keeps no open subtasks, as on the web. What a repeating one has under it also goes
        // on to its next copy.
        let below = before.recurrence != .null || before.parentTaskId == nil ? descendants(of: id, state: state) : []
        let stamp = TaskRegisters.iso(at)

        if done {
            var rows = seriesRows(of: before, state: state)
            if let i = rows.firstIndex(where: { $0.id == id }) { rows[i].isCompleted = true }
            var ops: [Op] = []
            var generated: [Change] = []
            var spawned = false
            if case .spawn(_, let sf, let wantedId) = decideSuccessor(before, completedAt: at, rows: rows, calc: calc) {
                spawned = true
                let made = spawn(before, sf, wantedId: wantedId, values: v, stamp: stamp, state: state)
                var new: [NewRecord] = [made.record]
                if let series = made.anchorSeries { fields["seriesId"] = .string(series) }
                for c in carriedSubtasks(of: id, dueDate: before.dueDate, rows: below, nextDueDate: sf.dueDate,
                                         completedAt: at, successorParentId: made.id, calendar: calendar) {
                    if let record = copy(c, stamp: stamp, reader: reader) { new.append(record) }
                }
                for record in new {
                    // A person's delete of it is held here: completing again brings it back, for real.
                    let old = reader.rec(TallyxSchema.tasks, record.id.value)
                    if let alive = old?.alive, !KeptEdits.isGenerated(alive.hlc) {
                        ops += [.restore(coll: TallyxSchema.tasks, id: record.id),
                                .edit(coll: TallyxSchema.tasks, id: record.id, fields: record.fields)]
                    } else {
                        generated.append(try stamped(.create(coll: TallyxSchema.tasks, id: record.id, fields: record.fields),
                                                     over: old?.alive?.hlc, device: device, state: state, at: at))
                    }
                }
            }
            if spawned || v["subtaskSettings"]?.objectValue?["autoComplete"] != .bool(false) {
                for sub in below where sub.value["isCompleted"] != .bool(true) {
                    ops.append(.edit(coll: TallyxSchema.tasks, id: Key(sub.id), fields: [
                        "isCompleted": .bool(true), "completedAt": .string(stamp), "updatedAt": .string(stamp),
                    ]))
                }
            }
            return Completion(fields: fields, ops: ops, generated: generated)
        }

        // Un-complete: reopen the subtasks this completion ticked, and retract the successor it made, only if
        // the user has not touched that.
        func moment(_ j: JSON?) -> Date? { j?.stringValue.flatMap(ServerDate.parse) }
        let ticked = moment(v["completedAt"])
        let reopened: [Op] = below.filter { $0.value["isCompleted"] == .bool(true) && ticked != nil && moment($0.value["completedAt"]) == ticked }
            .map { .edit(coll: TallyxSchema.tasks, id: Key($0.id), fields: [
                "isCompleted": .bool(false), "completedAt": .null, "updatedAt": .string(stamp),
            ]) }
        guard let seriesId = before.seriesId, let pattern = RecurrencePattern(json: before.recurrence) else {
            return Completion(fields: fields, ops: reopened)
        }
        let completedAt = v["completedAt"]?.stringValue.flatMap(ServerDate.parse) ?? at
        guard let next = calc.nextDueDate(currentDueDate: before.dueDate, completionDate: completedAt, pattern: pattern) else {
            return Completion(fields: fields, ops: reopened)
        }
        let wanted = successorId(seriesId: seriesId, nextDueDate: next)
        let rows = seriesRecords(of: before, state: state)
        let open = rows.filter { $0.value["isCompleted"] != .bool(true) && $0.value["isArchived"] != .bool(true) }
        guard let cand = open.first(where: { $0.id == wanted }) ?? open.first(where: { $0.value["dueDate"]?.stringValue == next }) else {
            return Completion(fields: fields, ops: reopened)
        }
        // The spawn gave it the anchor's tags, so only a difference is a change by the user.
        let live = { (values: [Key: JSON]) in Set(self.tagIds(values).filter { reader.visible(TallyxSchema.tags, $0) }) }
        let tagsChanged = live(cand.value) != live(v)
        guard isPristineSuccessor(before, SuccessorSource(id: cand.id, values: cand.value), tagsChangedOrAttached: tagsChanged, calendar: calendar) else {
            return Completion(fields: fields, ops: reopened)
        }
        let copies = descendants(of: cand.id, state: state)
        let carried = carriedSubtasks(of: id, dueDate: before.dueDate, rows: below, nextDueDate: cand.value["dueDate"]?.stringValue ?? next,
                                      completedAt: completedAt, successorParentId: cand.id, calendar: calendar)
        let untouched = copies.count == carried.count && carried.allSatisfy { c in
            copies.first { $0.id == c.id }.map { isPristineCarriedSubtask(c, $0.value) && live($0.value) == live(c.source) } ?? false
        }
        guard untouched else { return Completion(fields: fields, ops: reopened) }
        let gone = ([cand.id] + copies.map(\.id)).map { (TallyxSchema.tasks, Key($0)) }
        var ops: [Op] = []
        var generated: [Change] = []
        // A copy taken back while still generated: its delete and what that had seen are generated too, so
        // that a person's delete of it, made elsewhere, stands with its own note of what it had seen.
        var taken: [Key: String] = [:]
        for op in KeptEdits.deleting(gone, in: state) {
            switch op {
            case .delete(_, let key):
                if let alive = reader.rec(TallyxSchema.tasks, key.value)?.alive, KeptEdits.isGenerated(alive.hlc) {
                    let change = try stamped(op, over: alive.hlc, device: device, state: state, at: at)
                    taken[key] = change.alive?.hlc
                    generated.append(change)
                    continue
                }
            case .edit(_, let key, _):
                if let gone = taken[key] {
                    generated.append(try stamped(op, over: gone, device: device, state: state, at: at))
                    continue
                }
            default:
                break
            }
            ops.append(op)
        }
        return Completion(fields: fields, ops: reopened + ops, generated: generated)
    }

    private func stamped(_ op: Op, over: String?, device: String, state: State, at: Date) throws -> Change {
        let h = KeptEdits.generatedStamp(wall: Int(at.timeIntervalSince1970 * 1000), device: device, over: over)
        return try buildChange(state: state, schema: TallyxSchema.schema, device: device, h: h, op: op, vvSelf: 0)
    }

    private typealias NewRecord = (id: Key, fields: [Key: JSON])

    /// The ops that make the successor. `anchorSeries` is set when the finished task had no series yet.
    private func spawn(
        _ before: SuccessorSource, _ sf: SuccessorFields, wantedId: String?, values v: [Key: JSON], stamp: String, state: State
    ) -> (id: String, record: NewRecord, anchorSeries: String?) {
        let reader = StateReader(state)
        // The deterministic id, unless a LIVE row already holds it (an archived copy): then a fresh id,
        // as the server does.
        let taken = wantedId.map { reader.visible(TallyxSchema.tasks, $0) } ?? true
        let successor = (wantedId != nil && !taken) ? wantedId! : "task_" + newId()
        let old = reader.rec(TallyxSchema.tasks, successor)
        // A row from before series identity joins the series its copy starts, or un-completing it
        // could not find the copy.
        let series = sf.seriesId ?? "ser_" + newId()

        var sfields: [Key: JSON] = [
            "title": .string(sf.title), "notes": sf.notes,
            "categoryId": json(sf.categoryId), "parentTaskId": json(sf.parentTaskId),
            "dueDate": .string(sf.dueDate), "dueTime": json(sf.dueTime),
            "duration": sf.duration.map { .number(Double($0)) } ?? .null,
            "priority": json(sf.priority), "difficulty": json(sf.difficulty),
            "isImportant": .bool(sf.isImportant),
            "recurrence": sf.recurrence, "seriesId": .string(series), "seriesEndedAt": .null,
            "reminderAt": json(sf.reminderAt), "isCompleted": .bool(false), "completedAt": .null,
            "isArchived": .bool(false), "archivedAt": .null,
            "sortOrder": .number(maxSortOrder(state) + 1000),
            "createdAt": .string(stamp), "updatedAt": .string(stamp),
        ]
        // The next copy keeps this one's tags; a revived record drops any it had beyond them.
        for t in tagIds(recordValues(old)) { sfields[TallyxSchema.tagRegister(t)] = .bool(false) }
        for t in tagIds(v) where reader.visible(TallyxSchema.tags, t) { sfields[TallyxSchema.tagRegister(t)] = .bool(true) }
        return (successor, (Key(successor), sfields), sf.seriesId == nil ? series : nil)
    }

    private func copy(_ c: CarriedSubtask, stamp: String, reader: StateReader) -> NewRecord? {
        guard !reader.visible(TallyxSchema.tasks, c.id) else { return nil }
        var f: [Key: JSON] = [:]
        for k in ["title", "notes", "categoryId", "priority", "difficulty", "duration", "isImportant", "dueTime",
                  "recurrence", "seriesId", "seriesEndedAt", "sortOrder", "subtaskSettings"] {
            f[Key(k)] = c.source[Key(k)] ?? .null
        }
        f["parentTaskId"] = .string(c.parentTaskId)
        f["dueDate"] = json(c.dueDate)
        f["reminderAt"] = json(c.reminderAt)
        f["isCompleted"] = .bool(false); f["completedAt"] = .null
        f["isArchived"] = .bool(false); f["archivedAt"] = .null
        f["createdAt"] = .string(stamp); f["updatedAt"] = .string(stamp)
        let old = reader.rec(TallyxSchema.tasks, c.id)
        for t in tagIds(recordValues(old)) { f[TallyxSchema.tagRegister(t)] = .bool(false) }
        for t in tagIds(c.source) where reader.visible(TallyxSchema.tags, t) { f[TallyxSchema.tagRegister(t)] = .bool(true) }
        return (Key(c.id), f)
    }

    /// Every visible task under `id`, at any depth.
    private func descendants(of id: String, state: State) -> [(id: String, value: [Key: JSON])] {
        var byParent: [String: [(id: String, value: [Key: JSON])]] = [:]
        for (rid, rec) in state.colls[TallyxSchema.tasks] ?? [:] where isVisible(rec) {
            let v = recordValues(rec)
            if let p = v["parentTaskId"]?.stringValue { byParent[p, default: []].append((rid.value, v)) }
        }
        var out: [(id: String, value: [Key: JSON])] = []
        var queue = [id], seen: Set<String> = [id], n = 0
        while n < queue.count {
            for row in byParent[queue[n]] ?? [] where seen.insert(row.id).inserted {
                out.append(row)
                queue.append(row.id)
            }
            n += 1
        }
        return out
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

    /// The tags a task record's registers put it in.
    private func tagIds(_ values: [Key: JSON]) -> [String] {
        values.filter { $0.key.value.hasPrefix(TallyxSchema.tagPrefix) && $0.value == .bool(true) }
            .map { String($0.key.value.dropFirst(TallyxSchema.tagPrefix.count)) }
    }

    private func json(_ s: String?) -> JSON { s.map { .string($0) } ?? .null }

    private func maxSortOrder(_ state: State) -> Double {
        (state.colls[TallyxSchema.tasks] ?? [:]).values.filter(isVisible).compactMap { recordValues($0)["sortOrder"]?.numberValue }.max() ?? 0
    }

    /// A due date is a calendar date: `YYYY-MM-DD` in the device's calendar.
    private func dayString(_ d: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }
}

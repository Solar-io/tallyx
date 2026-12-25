import XCTest
import SwiftData
import TallyxCore

/// D2: the device store, the devsync-backed `DeviceWriter` and the recurrence successor over two
/// device libraries. Every test ends with the projection check (`DeviceLib.assertProjection`).
@MainActor
final class DeviceLibraryTests: XCTestCase {

    private var dir: URL!
    private var start: Date { toronto(2099, 3, 8, 21, 0) }

    private var hub: TestHub!
    override func setUp() async throws { dir = try makeTempDir("lib"); hub = try TestHub() }
    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    private func lib(_ device: String, _ clock: TestClock? = nil) throws -> DeviceLib {
        try DeviceLib(dir: dir, device: device, clock: clock ?? TestClock(start), hub: hub)
    }

    /// What a web device writes for a recurring task (iOS has no recurrence editor).
    private func seedRecurring(_ l: DeviceLib, id: String = "anchor") async throws {
        try await l.engine.write([.create(coll: TallyxSchema.tasks, id: Key(id), fields: [
            "title": "Water plants", "notes": .null, "categoryId": .null, "parentTaskId": .null,
            "priority": "high", "difficulty": "easy", "duration": .number(15), "isImportant": .bool(true),
            "reminderAt": .null, "sortOrder": .number(1000),
            "createdAt": "2099-03-01T10:00:00.000Z", "updatedAt": "2099-03-01T10:00:00.000Z",
            "dueDate": "2099-03-08", "dueTime": "09:30",
            "isCompleted": .bool(false), "completedAt": .null, "isArchived": .bool(false), "archivedAt": .null,
            "recurrence": .object(["pattern": "daily", "interval": .number(1)]), "seriesId": "ser_abc", "seriesEndedAt": .null,
        ])])
    }

    private func webSuccessorId() throws -> String {
        let doc = try JSON.parse(try Data(contentsOf: DeviceParityTests.fixtureURL))
        let c = try XCTUnwrap(doc["decide"]?.arrayValue?.first {
            $0["name"]?.stringValue == "spawns the next day" && $0["tz"]?.stringValue == "America/Toronto"
        })
        return try XCTUnwrap(c["expected"]?["id"]?.stringValue)
    }

    // MARK: the writer

    /// The form saves every field at once; only what the user changed may be written.
    func testSavingAFormLeavesAloneWhatTheUserDidNotChange() async throws {
        let l = try lib("DEVICE_A")
        let old = try await l.writer.createTag(TagDraft(name: "old"))
        let theirs = try await l.writer.createTag(TagDraft(name: "theirs"))
        let mine = try await l.writer.createTag(TagDraft(name: "mine"))
        let id = try await l.writer.createTask(TaskDraft(title: "Shopping", tagIds: [old]))
        func form(title: String, tags: [String]) -> TaskPatch {
            TaskPatch(title: title, notes: .some(nil), dueDate: .some(nil), dueTime: .some(nil), reminderAt: .some(nil),
                      duration: .some(nil), priority: Priority.none, difficulty: .some(nil), isImportant: false,
                      isCompleted: false, categoryId: .some(nil), tagIds: tags)
        }
        let opened = form(title: "Shopping", tags: [old])
        // arrives while the form is open
        try await l.writer.updateTask(id: id, TaskPatch(
            dueDate: .some(toronto(2099, 4, 2, 0, 0)), dueTime: .some("09:30"), priority: .high, isImportant: true,
            isCompleted: true, tagIds: [old, theirs]))

        var p = form(title: "Shopping today", tags: [old, mine])
        p.keepChanges(since: opened, tagsNow: try XCTUnwrap(l.task(id)).tags.map(\.id), calendar: l.calendar)
        try await l.writer.updateTask(id: id, p)

        let t = try XCTUnwrap(l.task(id))
        XCTAssertEqual(t.title, "Shopping today")
        XCTAssertEqual(t.dueDate.map { l.dayString($0) }, "2099-04-02")
        XCTAssertEqual(t.dueTime, "09:30")
        XCTAssertEqual(t.priority, .high)
        XCTAssertTrue(t.isImportant)
        XCTAssertTrue(t.isCompleted)
        XCTAssertEqual(Set(t.tags.map(\.name)), ["old", "theirs", "mine"])
    }

    /// The web writes notes as a Lexical object; that text must be kept too.
    func testNotesWrittenByTheWebAreKeptAsACopy() async throws {
        let clock = TestClock(start)
        let phone = try lib("DEVICE_A", clock), web = try lib("DEVICE_W", clock)
        let id = try await phone.writer.createTask(TaskDraft(title: "Shopping", notes: "start"))
        try await DeviceLib.sync(phone, web)
        let note: JSON = .object(["root": .object(["type": .string("root"), "children": .array([
            .object(["type": .string("paragraph"), "children": .array([.object(["type": .string("text"), "text": .string("from the web")])])]),
        ])])])
        try await web.engine.write([.edit(coll: TallyxSchema.tasks, id: Key(id), fields: [
            "notes": note, "nv.DEVICE_W": .object(["t": note, "s": .object([:])]),
        ])])
        clock.advance(60)
        try await phone.writer.updateTask(id: id, TaskPatch(notes: "from this phone"))
        try await DeviceLib.sync(phone, web)
        try await phone.writer.keepBothTexts()
        let listing = try phone.ctx.fetch(FetchDescriptor<TaskEntity>()).map { "\($0.title) | \($0.notes ?? "")" }.sorted()
        XCTAssertEqual(listing, ["Shopping (conflict copy) | from the web", "Shopping | from this phone"])
    }

    /// The detail form saves title and notes as it holds them; text that arrived under it must survive.
    func testSavingAFormKeepsTextThatArrivedWhileItWasOpen() async throws {
        let l = try lib("DEVICE_A")
        let id = try await l.writer.createTask(TaskDraft(title: "Shopping", notes: "start"))
        func listing() throws -> [String] {
            try l.ctx.fetch(FetchDescriptor<TaskEntity>()).map { "\($0.title) | \($0.notes ?? "")" }.sorted()
        }
        func save(notes: String, openedNotes: String) async throws {
            var p = TaskPatch(title: "Shopping", notes: .some(notes))
            p.keepChanges(since: TaskPatch(title: "Shopping", notes: .some(openedNotes)), tagsNow: [])
            try await l.writer.updateTask(id: id, p)
        }

        try await l.writer.updateTask(id: id, TaskPatch(notes: "from the Mac"))
        try await save(notes: "start", openedNotes: "start")      // nothing typed
        XCTAssertEqual(try listing(), ["Shopping | from the Mac"])

        try await save(notes: "typed here", openedNotes: "start")
        XCTAssertEqual(try listing(), ["Shopping (conflict copy) | from the Mac", "Shopping | typed here"])
    }

    func testEveryWriterCallKeepsTheProjectionAndEmitsOnlyChangedRegisters() async throws {
        let l = try lib("DEVICE_A")
        let cat = try await l.writer.createCategory(CategoryDraft(name: "Home", color: "#112233"))
        let sub = try await l.writer.createCategory(CategoryDraft(name: "Garden", parentId: cat))
        let tag = try await l.writer.createTag(TagDraft(name: "urgent"))
        try await l.assertProjection()

        let id = try await l.writer.createTask(TaskDraft(
            title: "Mow", notes: "front first", dueDate: toronto(2099, 4, 2, 0, 0), duration: 30, priority: .medium,
            difficulty: .easy, isImportant: true, categoryId: sub, tagIds: [tag]))
        try await l.assertProjection()
        let t = try XCTUnwrap(l.task(id))
        XCTAssertEqual(t.title, "Mow")
        XCTAssertEqual(l.dayString(try XCTUnwrap(t.dueDate)), "2099-04-02")
        XCTAssertEqual(t.category?.id, sub)
        XCTAssertEqual(t.tags.map(\.id), [tag])

        // An edit carries only what changed (plus updatedAt), and never `alive`.
        let before = l.engine.pendingChanges
        l.clock.advance(60)
        try await l.writer.updateTask(id: id, TaskPatch(title: "Mow the lawn"))
        let edit = try XCTUnwrap(l.engine.outbox.last)
        XCTAssertEqual(l.engine.pendingChanges, before + 1)
        XCTAssertEqual(Set(edit.fields.keys.map(\.value)), ["title", "tv.DEVICE_A", "updatedAt"], "a title edit records its version")
        XCTAssertNil(edit.alive, "an edit never writes alive (delete-wins)")

        // Setting a value the record already has writes nothing.
        try await l.writer.updateTask(id: id, TaskPatch(title: "Mow the lawn", priority: .medium))
        XCTAssertEqual(l.engine.pendingChanges, before + 1)

        // A group is written whole: the due date changes, its sibling dueTime travels with it.
        try await l.writer.updateTask(id: id, TaskPatch(dueDate: .some(toronto(2099, 4, 9, 0, 0))))
        let due = try XCTUnwrap(l.engine.outbox.last)
        XCTAssertEqual(Set(due.fields.keys.map(\.value)), ["due", "updatedAt"])
        XCTAssertEqual(due.fields["due"]?.value["dueDate"]?.stringValue, "2099-04-09")

        try await l.writer.updateTask(id: id, TaskPatch(notes: .some(nil), difficulty: .some(.hard), isImportant: false, categoryId: .some(nil), tagIds: []))
        try await l.assertProjection()
        XCTAssertNil(l.task(id)?.notes)
        XCTAssertNil(l.task(id)?.category)
        XCTAssertEqual(l.task(id)?.tags.count, 0)
        XCTAssertEqual(l.task(id)?.difficulty, .hard)

        try await l.writer.setCompleted(id: id, true)
        XCTAssertEqual(l.task(id)?.isCompleted, true)
        XCTAssertNotNil(l.task(id)?.completedAt)
        try await l.writer.setCompleted(id: id, false)
        XCTAssertEqual(l.task(id)?.isCompleted, false)
        try await l.assertProjection()

        try await l.writer.updateCategory(id: sub, CategoryPatch(name: "Yard", parentId: .some(nil)))
        XCTAssertEqual(l.categories.first { $0.id == sub }?.name, "Yard")
        XCTAssertNil(l.categories.first { $0.id == sub }?.parentId)
        try await l.assertProjection()

        try await l.writer.archiveTask(id: id)
        XCTAssertEqual(l.task(id)?.isArchived, true)
        try await l.assertProjection()

        // Undo of the phone's "delete".
        try await l.writer.unarchiveTask(id: id)
        XCTAssertEqual(l.task(id)?.isArchived, false)
        XCTAssertNil(l.task(id)?.archivedAt)
        try await l.assertProjection()
        try await l.writer.archiveTask(id: id)

        try await l.writer.deleteCategory(id: cat)
        XCTAssertNil(l.categories.first { $0.id == cat })
        try await l.assertProjection()

        do { try await l.writer.updateTask(id: "nope", TaskPatch(title: "x")); XCTFail("expected notFound") }
        catch { XCTAssertEqual(error as? LibraryWriterError, .notFound("nope")) }
    }

    func testDeletingACategoryClearsItFromTasksAndTheRecordStays() async throws {
        let l = try lib("DEVICE_A")
        let cat = try await l.writer.createCategory(CategoryDraft(name: "Work"))
        let id = try await l.writer.createTask(TaskDraft(title: "Report", categoryId: cat))
        XCTAssertEqual(l.task(id)?.category?.id, cat)
        try await l.writer.deleteCategory(id: cat)
        XCTAssertNil(l.task(id)?.category)
        // the task's own register still names the category: nothing materialised is written back
        let values = try await l.taskValues()
        XCTAssertEqual(values[id]?["categoryId"]?.stringValue, cat)
        try await l.assertProjection()
    }

    func testStateReloadsFromTheStoreExactly() async throws {
        let l = try lib("DEVICE_A")
        _ = try await l.writer.createTask(TaskDraft(title: "one"))
        let tag = try await l.writer.createTag(TagDraft(name: "t"))
        _ = try await l.writer.createTask(TaskDraft(title: "two", tagIds: [tag]))
        let fresh = SwiftDataDevsyncStore(context: l.ctx, calendar: l.calendar)
        let loadedOpt = try await fresh.load()
        let loaded = try XCTUnwrap(loadedOpt)
        let canon = try await l.canon()
        XCTAssertEqual(canonicalState(loaded.state), canon)
        XCTAssertEqual(loaded.device, "DEVICE_A")
        XCTAssertEqual(loaded.outboxChanges, l.engine.outbox)
        XCTAssertEqual(loaded.hlc.l, l.clock.ms)
        try await l.assertProjection()
    }

    // MARK: atomic commit

    func testAFailedCommitLeavesRecordsEntitiesAndMetaUnchanged() async throws {
        let l = try lib("DEVICE_A")
        let id = try await l.writer.createTask(TaskDraft(title: "keep me"))
        try await l.assertProjection()

        func snapshot() throws -> [String] {
            let records = try l.ctx.fetch(FetchDescriptor<DSRecordEntity>()).map { "\($0.key)=\($0.json)" }.sorted()
            let meta = try l.ctx.fetch(FetchDescriptor<DSMetaEntity>()).map(\.json)
            let ents = l.tasks.map { "\($0.id)|\($0.title)|\($0.isCompleted)|\($0.isArchived)" }.sorted()
            return records + meta + ents
        }
        let stateBefore = try await l.canon()
        let pendingBefore = l.engine.pendingChanges
        let snap = try snapshot()

        struct Boom: Error {}
        l.store.beforeSave = { throw Boom() }
        do { try await l.writer.updateTask(id: id, TaskPatch(title: "changed", isCompleted: true)); XCTFail("expected a throw") }
        catch { XCTAssertTrue(error is Boom) }
        do { _ = try await l.writer.createTask(TaskDraft(title: "also lost")); XCTFail("expected a throw") }
        catch { XCTAssertTrue(error is Boom) }
        l.store.beforeSave = nil
        XCTAssertEqual(try snapshot(), snap, "records, entities and meta all unchanged")
        let stateAfter = try await l.canon()
        XCTAssertEqual(stateAfter, stateBefore)
        XCTAssertEqual(l.engine.pendingChanges, pendingBefore)
        XCTAssertEqual(l.task(id)?.title, "keep me")
        try await l.assertProjection()

        try await l.writer.updateTask(id: id, TaskPatch(title: "changed"))
        XCTAssertEqual(l.task(id)?.title, "changed", "the same write succeeds once the fault is gone")
        try await l.assertProjection()
    }

    // MARK: delete-wins and lww

    func testDeleteWinsOnTheRecordAndKeepsAnOfflineEditAsACopy() async throws {
        let clockA = TestClock(start), clockB = TestClock(start)
        let a = try lib("DEVICE_A", clockA), b = try lib("DEVICE_B", clockB)
        let id = try await a.writer.createTask(TaskDraft(title: "original"))
        try await DeviceLib.sync(a, b)
        XCTAssertEqual(b.task(id)?.title, "original")

        // A deletes the task; B, offline and LATER, edits the title.
        clockA.advance(10)
        try await a.engine.write([.delete(coll: TallyxSchema.tasks, id: Key(id))])
        clockB.advance(3600)
        try await b.writer.updateTask(id: id, TaskPatch(title: "edited offline"))
        XCTAssertEqual(b.task(id)?.title, "edited offline")

        try await DeviceLib.sync(a, b)
        XCTAssertNil(a.task(id), "gone on A")
        XCTAssertNil(b.task(id), "gone on B: the edit did not revive it")
        try await b.writer.keepBothTexts()
        try await DeviceLib.sync(a, b)
        XCTAssertEqual(a.tasks.map(\.title), ["edited offline (deleted, edit kept)"])
        XCTAssertEqual(b.tasks.map(\.title), ["edited offline (deleted, edit kept)"])
        let sa = try await a.state(), sb = try await b.state()
        XCTAssertEqual(canonicalState(sa), canonicalState(sb))
        XCTAssertFalse(isVisible(sa.colls[TallyxSchema.tasks]?[Key(id)]))
        try await a.assertProjection()
        try await b.assertProjection()
    }

    /// What the Mac does to delete a task: the delete, and what it had seen.
    private func delete(_ l: DeviceLib, _ coll: Key, _ id: String) async throws {
        try await l.engine.write(KeptEdits.deleting([(coll, Key(id))], in: try await l.state()))
    }

    /// The phone edits offline, the Mac deletes: the text survives on both, whichever reconnects first
    /// and whichever of the edit and the delete came later.
    func testAnEditTheDeleteHadNotSeenSurvivesInEitherOrder() async throws {
        for (n, editFirst) in [true, false, true, false].enumerated() {
            hub = try TestHub()
            let clockA = TestClock(start), clockB = TestClock(start)
            let a = try lib("DEVICEA\(n)", clockA), b = try lib("DEVICEB\(n)", clockB)
            let id = try await a.writer.createTask(TaskDraft(title: "Shopping", notes: "start"))
            try await DeviceLib.sync(a, b)
            clockA.advance(editFirst ? 3600 : 10)
            clockB.advance(editFirst ? 10 : 3600)
            try await b.writer.updateTask(id: id, TaskPatch(notes: "milk"))
            try await delete(a, TallyxSchema.tasks, id)

            let order = n < 2 ? [a, b] : [b, a]
            for _ in 0..<3 {
                for d in order {
                    try await d.syncThroughHub()
                    try await d.writer.keepBothTexts()
                }
            }
            for d in [a, b] {
                XCTAssertEqual(d.tasks.map { "\($0.title) | \($0.notes ?? "")" }, ["Shopping (deleted, edit kept) | milk"], "case \(n)")
                try await d.assertProjection()
            }
        }
    }

    func testADeleteOfWhatWasSeenStaysDeletedAndSoDoesADeletedCopy() async throws {
        let a = try lib("DEVICE_A"), b = try lib("DEVICE_B")
        let id = try await a.writer.createTask(TaskDraft(title: "Shopping"))
        let other = try await a.writer.createTask(TaskDraft(title: "Other"))
        try await DeviceLib.sync(a, b)
        b.clock.advance(10)
        try await b.writer.updateTask(id: other, TaskPatch(notes: "milk"))
        try await DeviceLib.sync(a, b)
        a.clock.advance(60)
        try await delete(a, TallyxSchema.tasks, id)
        try await DeviceLib.sync(a, b)
        try await b.writer.keepBothTexts()
        XCTAssertEqual(b.tasks.map(\.title), ["Other"])

        b.clock.advance(10)
        try await b.writer.updateTask(id: other, TaskPatch(notes: "eggs"))
        a.clock.advance(60)
        try await delete(a, TallyxSchema.tasks, other)
        try await DeviceLib.sync(a, b)
        try await b.writer.keepBothTexts()
        let copy = try XCTUnwrap(b.tasks.first)
        XCTAssertEqual(copy.title, "Other (deleted, edit kept)")
        b.clock.advance(60)
        try await delete(b, TallyxSchema.tasks, copy.id)
        try await b.writer.keepBothTexts()
        try await DeviceLib.sync(a, b)
        try await a.writer.keepBothTexts()
        XCTAssertEqual(a.tasks.count + b.tasks.count, 0)
    }

    /// A list the phone deletes while it is renamed elsewhere comes back under its new name.
    func testARenamedListSurvivesTheWritersDelete() async throws {
        let a = try lib("DEVICE_A"), b = try lib("DEVICE_B")
        let cat = try await a.writer.createCategory(CategoryDraft(name: "Work"))
        let gone = try await a.writer.createCategory(CategoryDraft(name: "Home"))
        try await DeviceLib.sync(a, b)
        b.clock.advance(10)
        try await b.writer.updateCategory(id: cat, CategoryPatch(name: "Office"))
        a.clock.advance(60)
        try await a.writer.deleteCategory(id: cat)
        try await a.writer.deleteCategory(id: gone)
        try await DeviceLib.sync(a, b)
        try await a.writer.keepBothTexts()
        try await DeviceLib.sync(a, b)
        for d in [a, b] {
            XCTAssertEqual(d.categories.map(\.name), ["Office (deleted, edit kept)"])
        }
    }

    /// One editor's changes arriving one sync at a time, in any order, or all together: one copy each.
    func testKeptCopiesDoNotDependOnHowTheChangesArrived() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/kept-edits.json")
        let batches = try XCTUnwrap(try JSON.parse(try Data(contentsOf: url))["batches"])
        let steps = try XCTUnwrap(batches["steps"]?.arrayValue).map { $0.arrayValue ?? [] }
        XCTAssertEqual(steps.count, 3)
        let expected = try XCTUnwrap(batches["expected"]?.arrayValue).map { e in
            ["coll", "name", "notes", "priority", "color", "parent"].map { e[$0]?.stringValue ?? "-" }.joined(separator: "|")
        }.sorted()
        XCTAssertEqual(expected.count, 4)

        for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
            for together in [false, true] {
                var state = State()
                for (coll, records) in batches["state"]?["colls"]?.objectValue ?? [:] {
                    for (id, rec) in records.objectValue ?? [:] {
                        var change: [Key: JSON] = ["coll": .string(coll.value), "id": .string(id.value), "fields": rec["fields"] ?? .null]
                        change["alive"] = rec["alive"]
                        XCTAssertNotNil(mergeChange(&state, raw: .object(change), schema: TallyxSchema.schema))
                    }
                }
                var tickCount = 0
                func copy() throws {
                    let ops = KeptEdits.missingCopies(state)
                    for op in ops {
                        tickCount += 1
                        let h = encodeHlc(l: 1_790_000_100_000 + tickCount, c: 0, device: "DEVICE_P")
                        mergeChange(&state, try buildChange(state: state, schema: TallyxSchema.schema, device: "DEVICE_P", h: h, op: op, vvSelf: 0),
                                    schema: TallyxSchema.schema)
                    }
                }
                for n in order {
                    for raw in steps[n] { XCTAssertNotNil(mergeChange(&state, raw: raw, schema: TallyxSchema.schema)) }
                    if !together { try copy() }
                }
                try copy()
                XCTAssertEqual(listing(state), expected, "order \(order), together \(together)")
                XCTAssertTrue(KeptEdits.missingCopies(state).isEmpty, "a second pass writes nothing")
            }
        }
    }

    private func listing(_ state: State) -> [String] {
        state.colls.flatMap { coll, records in
            records.values.filter { isVisible($0) }.map { rec in
                let v = recordValues(rec)
                let parent = v["parentTaskId"]?.stringValue.flatMap { state.colls[TallyxSchema.tasks]?[Key($0)] }
                return [coll.value, (v["title"] ?? v["name"])?.stringValue, v["notes"]?.stringValue, v["priority"]?.stringValue,
                        v["color"]?.stringValue, parent.flatMap { recordValues($0)["title"]?.stringValue }]
                    .map { $0 ?? "-" }.joined(separator: "|")
            }
        }.sorted()
    }

    /// Three phones: the Mac's delete, then the phone's two edits in separate syncs.
    func testEditsInSeparateSyncsLeaveOneCopyOnThreeDevices() async throws {
        let clockA = TestClock(start), clockB = TestClock(start)
        let a = try lib("DEVICE_A", clockA), b = try lib("DEVICE_B", clockB), c = try lib("DEVICE_C")
        let id = try await a.writer.createTask(TaskDraft(title: "Shopping", notes: "start"))
        try await DeviceLib.sync(a, b)
        try await DeviceLib.sync(a, c)

        clockB.advance(10)
        try await b.writer.updateTask(id: id, TaskPatch(notes: "milk"))
        try await b.syncThroughHub()
        // B's second edit is made before it hears of the delete.
        clockB.advance(10)
        try await b.writer.updateTask(id: id, TaskPatch(priority: .high))
        clockA.advance(3600)
        try await delete(a, TallyxSchema.tasks, id)
        try await a.syncThroughHub()
        try await a.writer.keepBothTexts()
        try await a.syncThroughHub()
        try await c.syncThroughHub()
        try await c.writer.keepBothTexts()
        XCTAssertEqual(c.tasks.map { "\($0.title) | \($0.notes ?? "") | \($0.priority)" }, ["Shopping (deleted, edit kept) | milk | none"])

        for _ in 0..<4 {
            for d in [b, a, c] {
                try await d.syncThroughHub()
                try await d.writer.keepBothTexts()
            }
        }
        for d in [a, b, c] {
            XCTAssertEqual(d.tasks.map { "\($0.title) | \($0.notes ?? "") | \($0.priority)" }, ["Shopping (deleted, edit kept) | milk | high"])
            try await d.assertProjection()
        }
        let states = [try await a.canon(), try await b.canon(), try await c.canon()]
        XCTAssertEqual(Set(states).count, 1)
    }

    /// `tests/fixtures/kept-edits.json` is what the web makes of the same state.
    func testKeptCopiesMatchTheWebs() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/kept-edits.json")
        let doc = try JSON.parse(try Data(contentsOf: url))
        let state = reviveState(try XCTUnwrap(doc["state"]))
        let made = KeptEdits.missingCopies(state).compactMap { op -> [String]? in
            guard case let .create(coll, id, f) = op else { return nil }
            return [coll.value, id.value, (f["title"] ?? f["name"])?.stringValue ?? "", f["notes"]?.stringValue ?? "",
                    f["parentTaskId"]?.stringValue ?? ""]
        }.sorted { $0[1] < $1[1] }
        let want = try XCTUnwrap(doc["expected"]?.arrayValue).map { e in
            ["coll", "id", "name", "notes", "parent"].map { e[Key($0)]?.stringValue ?? "" }
        }
        XCTAssertEqual(want.count, 7)
        XCTAssertEqual(made, want)
    }

    func testLastWriterWinsForEveryField() async throws {
        let clockA = TestClock(start), clockB = TestClock(start)
        let a = try lib("DEVICE_A", clockA), b = try lib("DEVICE_B", clockB)
        let id = try await a.writer.createTask(TaskDraft(title: "t", notes: "n", dueDate: toronto(2099, 4, 1, 0, 0), duration: 5, priority: .low, isImportant: false))
        try await DeviceLib.sync(a, b)

        clockA.advance(100)
        try await a.writer.updateTask(id: id, TaskPatch(title: "A title", notes: .some("A notes"), dueDate: .some(toronto(2099, 4, 2, 0, 0)), duration: .some(10), priority: .high, isImportant: true))
        clockB.advance(200)   // B writes later: B wins every field it touches
        try await b.writer.updateTask(id: id, TaskPatch(title: "B title", notes: .some("B notes"), dueDate: .some(toronto(2099, 4, 3, 0, 0)), duration: .some(20), priority: .medium))
        clockA.advance(300)   // A edits ONE field even later: it wins that field only
        try await a.writer.updateTask(id: id, TaskPatch(priority: Priority.none))
        try await DeviceLib.sync(a, b)

        for l in [a, b] {
            let t = try XCTUnwrap(l.task(id))
            XCTAssertEqual(t.title, "B title")
            XCTAssertEqual(t.notes, "B notes")
            XCTAssertEqual(l.dayString(try XCTUnwrap(t.dueDate)), "2099-04-03")
            XCTAssertEqual(t.duration, 20)
            XCTAssertEqual(t.priority, Priority.none)
            XCTAssertEqual(t.isImportant, true, "B did not touch it (its value already matched): only A wrote it")
            try await l.assertProjection()
        }
        let ca = try await a.canon(), cb = try await b.canon()
        XCTAssertEqual(ca, cb)
    }

    // MARK: recurrence

    func testTwoDevicesCompletingTheSameInstanceProduceOneSuccessorWithTheWebId() async throws {
        let a = try lib("DEVICE_A"), b = try lib("DEVICE_B")
        try await seedRecurring(a)
        try await DeviceLib.sync(a, b)

        // Both complete the same instance offline, the same evening, in Toronto.
        try await a.writer.setCompleted(id: "anchor", true)
        try await b.writer.setCompleted(id: "anchor", true)
        try await DeviceLib.sync(a, b)

        let want = try webSuccessorId()
        XCTAssertEqual(want, "occ_fkyrgawp6pnpkzppu6y4f2mx")
        for l in [a, b] {
            let open = try await l.taskValues().filter { $0.value["seriesId"]?.stringValue == "ser_abc" && $0.value["isCompleted"] != .bool(true) }
            XCTAssertEqual(open.count, 1, "exactly one open instance on \(l.device)")
            XCTAssertEqual(open.keys.first, want, "the successor id equals the web's")
            XCTAssertEqual(open[want]?["dueDate"]?.stringValue, "2099-03-09")
            XCTAssertEqual(open[want]?["title"]?.stringValue, "Water plants")
            XCTAssertEqual(open[want]?["priority"]?.stringValue, "high")
            XCTAssertEqual(l.tasks.count, 2)
            XCTAssertEqual(l.task("anchor")?.isCompleted, true)
            XCTAssertEqual(l.dayString(try XCTUnwrap(l.task(want)?.dueDate)), "2099-03-09")
            XCTAssertEqual(l.task(want)?.dueTime, "09:30")
            try await l.assertProjection()
        }
        let ca = try await a.canon(), cb = try await b.canon()
        XCTAssertEqual(ca, cb)
    }

    func testUncompleteTombstonesAPristineSuccessorAndCompletingAgainRestoresIt() async throws {
        let l = try lib("DEVICE_A")
        try await seedRecurring(l)
        let sid = try webSuccessorId()

        try await l.writer.setCompleted(id: "anchor", true)
        XCTAssertNotNil(l.task(sid))
        try await l.assertProjection()

        l.clock.advance(60)
        try await l.writer.setCompleted(id: "anchor", false)
        XCTAssertNil(l.task(sid), "retracted")
        XCTAssertEqual(l.task("anchor")?.isCompleted, false)
        let st = try await l.state()
        XCTAssertNotNil(st.colls[TallyxSchema.tasks]?[Key(sid)], "a tombstone record remains")
        XCTAssertFalse(isVisible(st.colls[TallyxSchema.tasks]?[Key(sid)]))
        try await l.assertProjection()

        l.clock.advance(60)
        try await l.writer.setCompleted(id: "anchor", true)
        XCTAssertNotNil(l.task(sid), "completing again revives the deterministic successor")
        XCTAssertEqual(l.tasks.count, 2)
        try await l.assertProjection()
    }

    func testUncompleteKeepsASuccessorTheUserHasEdited() async throws {
        let l = try lib("DEVICE_A")
        try await seedRecurring(l)
        let sid = try webSuccessorId()
        try await l.writer.setCompleted(id: "anchor", true)
        l.clock.advance(60)
        try await l.writer.updateTask(id: sid, TaskPatch(title: "Water plants (side garden too)"))
        l.clock.advance(60)
        try await l.writer.setCompleted(id: "anchor", false)
        XCTAssertNotNil(l.task(sid), "an edited successor is left alone")
        XCTAssertEqual(l.tasks.count, 2)
        try await l.assertProjection()
    }

    func testAReceivingDeviceNeverSpawnsOrRetracts() async throws {
        let a = try lib("DEVICE_A"), b = try lib("DEVICE_B")
        try await seedRecurring(a)
        try await DeviceLib.sync(a, b)
        XCTAssertEqual(b.tasks.count, 1)

        // A completion that reaches B without a successor record (written below the spawner):
        // B must not make one.
        a.clock.advance(5)
        try await a.engine.write([.edit(coll: TallyxSchema.tasks, id: "anchor", fields: ["isCompleted": .bool(true), "completedAt": "2099-03-08T21:00:00.000Z"])])
        try await b.receive(from: a)
        XCTAssertEqual(b.task("anchor")?.isCompleted, true)
        XCTAssertEqual(b.tasks.count, 1, "no successor spawned by a remote completion")

        // ... and a remote un-complete retracts nothing.
        a.clock.advance(5)
        try await a.engine.write([.edit(coll: TallyxSchema.tasks, id: "anchor", fields: ["isCompleted": .bool(false), "completedAt": .null])])
        try await b.receive(from: a)
        XCTAssertEqual(b.task("anchor")?.isCompleted, false)
        try await b.assertProjection()
    }

    func testCompletingANonRecurringTaskSpawnsNothing() async throws {
        let l = try lib("DEVICE_A")
        let id = try await l.writer.createTask(TaskDraft(title: "once"))
        try await l.writer.setCompleted(id: id, true)
        XCTAssertEqual(l.tasks.count, 1)
        let changes = l.engine.outbox.filter { $0.coll == TallyxSchema.tasks }
        XCTAssertEqual(Set(changes.map(\.id.value)), [id])
        try await l.assertProjection()
    }

    func testSuccessorSpawnAndCompletionAreOneEngineWrite() async throws {
        let l = try lib("DEVICE_A")
        try await seedRecurring(l)
        let before = l.engine.pendingChanges
        try await l.writer.setCompleted(id: "anchor", true)
        XCTAssertEqual(l.engine.pendingChanges, before + 2, "the completion edit and the successor create")
        let last2 = Array(l.engine.outbox.suffix(2))
        XCTAssertEqual(last2[0].id.value, "anchor")
        XCTAssertEqual(last2[1].alive?.value, .bool(true))
    }

    // MARK: remote pages and performance

    func testAHundredChangePageCommitsInUnder150msWithTwoThousandTasks() async throws {
        let l = try lib("DEVICE_A")
        let ops: [Op] = (0..<2000).map { i in
            .create(coll: TallyxSchema.tasks, id: Key("t\(i)"), fields: [
                "title": .string("task \(i)"), "priority": "low", "sortOrder": .number(Double(i)),
                "createdAt": "2099-03-01T10:00:00.000Z", "updatedAt": "2099-03-01T10:00:00.000Z",
                "isCompleted": .bool(false), "isArchived": .bool(false),
            ])
        }
        try await l.engine.write(ops)
        XCTAssertEqual(l.tasks.count, 2000)

        let remote = "REMOTE01"
        var st = try await l.state()
        var page: [Change] = []
        for i in 0..<100 {
            let h = encodeHlc(l: l.clock.ms + 10_000 + i, c: 0, device: remote)
            let ch = try buildChange(state: st, schema: TallyxSchema.schema, device: remote, h: h,
                                     op: .edit(coll: TallyxSchema.tasks, id: Key("t\(i * 7)"), fields: ["title": .string("remote \(i)")]), vvSelf: forkCounterSeed)
            mergeChange(&st, ch, schema: TallyxSchema.schema)
            page.append(ch)
        }
        let clock = ContinuousClock()
        // The commit a pulled page makes: merge into the persisted value, then one store commit.
        let engineNow = try await l.engine.holder.get()
        var p = await engineNow.persisted
        let hlcs = page.flatMap { changeHlcs($0) }
        for ch in page { mergeChange(&p.state, ch, schema: TallyxSchema.schema) }
        p.hlc = receive(p.hlc, wall: l.clock.ms, batch: hlcs).clock
        let touched = page.map { (coll: $0.coll, id: $0.id) }
        let elapsed = try await clock.measure { try await l.store.commit(p, delta: Delta(source: .remote(transport: "relay"), records: touched)) }
        let ms = Double(elapsed.components.seconds) * 1000 + Double(elapsed.components.attoseconds) / 1e15
        print("D2 perf: 100-change page on 2000 tasks committed in \(ms) ms")
        XCTAssertLessThan(ms, 150)
        XCTAssertEqual(l.task("t7")?.title, "remote 1")
        XCTAssertEqual(l.tasks.count, 2000)
        // The commit went straight to the store, so the engine's copy is stale: compare the store with the merged value.
        let loaded = try await l.store.load()
        XCTAssertEqual(loaded.map { canonicalState($0.state) }, canonicalState(p.state))
        let want = TaskRegisters.project(p.state)[TallyxSchema.tasks] ?? [:]
        for t in l.tasks { XCTAssertEqual(t.title, want[t.id]?["title"]?.stringValue, "title \(t.id)") }
    }

    func testRemoteCategoryAndTagVisibilityRipplesIntoTasks() async throws {
        let a = try lib("DEVICE_A"), b = try lib("DEVICE_B")
        let cat = try await a.writer.createCategory(CategoryDraft(name: "Work"))
        let tag = try await a.writer.createTag(TagDraft(name: "x"))
        let id = try await a.writer.createTask(TaskDraft(title: "t", categoryId: cat, tagIds: [tag]))
        try await DeviceLib.sync(a, b)
        XCTAssertEqual(b.task(id)?.category?.id, cat)
        XCTAssertEqual(b.task(id)?.tags.count, 1)

        a.clock.advance(30)
        try await a.engine.write([.delete(coll: TallyxSchema.categories, id: Key(cat)), .delete(coll: TallyxSchema.tags, id: Key(tag))])
        try await b.receive(from: a)
        XCTAssertNil(b.task(id)?.category)
        XCTAssertEqual(b.task(id)?.tags.count, 0)
        try await b.assertProjection()

        // a deleted parent hides its subtasks
        let parent = try await b.writer.createTask(TaskDraft(title: "parent"))
        let childOps: [Op] = [.create(coll: TallyxSchema.tasks, id: "child", fields: ["title": "child", "parentTaskId": .string(parent)])]
        b.clock.advance(10)
        try await b.engine.write(childOps)
        XCTAssertNotNil(b.task("child"))
        b.clock.advance(10)
        try await b.engine.write([.delete(coll: TallyxSchema.tasks, id: Key(parent))])
        XCTAssertNil(b.task("child"), "a task under a deleted parent is not projected")
        try await b.assertProjection()
    }

    // MARK: lifecycle and seams

    func testWipeLocalEmptiesTheLibrary() async throws {
        let l = try lib("DEVICE_A")
        _ = try await l.writer.createTask(TaskDraft(title: "x"))
        _ = try await l.writer.createCategory(CategoryDraft(name: "c"))
        try await l.writer.wipeLocal()
        XCTAssertEqual(l.tasks.count + l.categories.count + l.tags.count, 0)
        XCTAssertEqual(try l.ctx.fetchCount(FetchDescriptor<DSRecordEntity>()), 0)
        XCTAssertEqual(try l.ctx.fetchCount(FetchDescriptor<DSMetaEntity>()), 0)
        _ = try await l.writer.createTask(TaskDraft(title: "after"))
        XCTAssertEqual(l.tasks.count, 1)
        try await l.assertProjection()
    }

    func testTheRegistryBuildsTheDeviceWriterOverTheDeviceStore() async throws {
        let registry = LibraryRegistry(supportDirectory: dir)
        let mode = LibraryMode.device(libraryId: "lib1")
        let container = try registry.makeContainer(for: mode)
        let writer = registry.makeWriter(for: mode, context: container.mainContext, server: ServerHooks(push: {}, fullSync: {}))
        XCTAssertTrue(writer is DeviceWriter)
        let id = try await writer.createTask(TaskDraft(title: "via registry"))
        let rows = try container.mainContext.fetch(FetchDescriptor<TaskEntity>())
        XCTAssertEqual(rows.map(\.id), [id])
        XCTAssertEqual(try container.mainContext.fetchCount(FetchDescriptor<DSRecordEntity>()), 1)
        XCTAssertEqual(rows.first?.syncStatus, .synced)
    }

    func testTheServerSchemaStillHasOnlyTheThreeEntities() throws {
        let registry = LibraryRegistry(supportDirectory: dir, serverStoreOverride: dir.appendingPathComponent("server.store"))
        let container = try registry.makeContainer(for: .server)
        let names = Set(container.schema.entities.map(\.name))
        XCTAssertEqual(names, ["TaskEntity", "CategoryEntity", "TagEntity"])
    }
}

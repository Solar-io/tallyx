import XCTest
import SwiftData
import TallyxCore
import DevsyncCore
@testable import Tallyx

/// Back up, wipe, restore, compare; and the CSV, which must be the web's (tests/fixtures/backup-export.*).
@MainActor
final class BackupRestoreTests: XCTestCase {
    private var dir: URL!

    override func setUp() async throws { dir = try makeTempDir("data") }
    override func tearDown() {
        UserDefaults.standard.removePersistentDomain(forName: dir.lastPathComponent)
        try? FileManager.default.removeItem(at: dir)
    }

    private func fixture(_ name: String) throws -> Data {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("tests/fixtures/\(name)")
        return try Data(contentsOf: url)
    }

    private func lib(_ name: String) throws -> DeviceLib {
        try DeviceLib(dir: dir, device: name, clock: TestClock(toronto(2099, 2, 1)))
    }

    /// The rows of a backup without what a restore is allowed to change.
    private func rows(_ data: Data) throws -> [String] {
        let file = try JSON.parse(data)
        return ["categories", "tags", "tasks"].flatMap { key in
            (file[Key(key)]?.arrayValue ?? []).map { row in
                canonicalJson(.object((row.objectValue ?? [:]).filter { $0.key != "updatedAt" }))
            }
        }
    }

    func testARestoredBackupHoldsWhatWasSavedAndRestoringAgainAddsNothing() async throws {
        let a = try lib("DEVICE_A")
        let first = try await a.writer.restore(backup: fixture("backup-export.json"))
        XCTAssertEqual(first, DeviceRestore.Summary(tasks: 5, categories: 3, tags: 2, alreadyThere: 0, skipped: 0, archived: 1))
        try await a.assertProjection()
        XCTAssertEqual(a.task("t2")?.parentTaskId, "t1")
        XCTAssertEqual(a.task("t1")?.category?.name, "Q1 / Q2")
        XCTAssertEqual(a.task("t1")?.tags.map(\.name), ["home; garden"])
        XCTAssertEqual(a.task("t3")?.isArchived, true)

        let saved = DeviceBackup.json(try await a.state())
        XCTAssertEqual(try rows(saved).count, 10)
        let b = try lib("DEVICE_B")
        _ = try await b.writer.restore(backup: saved)
        let restored = DeviceBackup.json(try await b.state())
        XCTAssertEqual(try rows(restored), try rows(saved))

        let before = try await b.canon()
        let again = try await b.writer.restore(backup: saved)
        XCTAssertEqual(again, DeviceRestore.Summary(tasks: 0, categories: 0, tags: 0, alreadyThere: 10, skipped: 0, archived: 1))
        XCTAssertEqual(again.text, "Nothing new to add. 1 task in the file is deleted or archived, so not in your lists. To bring one back, open Browse, then Archived.")
        let after = try await b.canon()
        XCTAssertEqual(after, before)
    }

    func testARestoreBringsBackADeletedTaskAndLeavesAChangedOneAlone() async throws {
        let a = try lib("DEVICE_A")
        _ = try await a.writer.restore(backup: fixture("backup-export.json"))
        try await a.writer.updateTask(id: "t4", TaskPatch(title: "Water the ferns"))
        try await a.engine.write([.delete(coll: TallyxSchema.tasks, id: "t5")])
        XCTAssertNil(a.task("t5"))

        let summary = try await a.writer.restore(backup: fixture("backup-export.json"))
        XCTAssertEqual(summary.text, "Added 1 task, 0 lists and 0 tags. 1 task in the file is deleted or archived, so not in your lists. To bring one back, open Browse, then Archived.")
        XCTAssertEqual(a.task("t5")?.title, " padded ")
        XCTAssertEqual(a.task("t4")?.title, "Water the ferns")
        try await a.assertProjection()
    }

    /// Delete on the phone is archive: the copy from before must not be answered with "already here", and the task
    /// brought back under Archived must stay back on every synced device.
    func testADeletedTaskIsSaidToBeHiddenAndComesBackForGoodFromArchived() async throws {
        let hub = try TestHub()
        let clock = TestClock(toronto(2099, 2, 1))
        let a = try DeviceLib(dir: dir, device: "DEVICE_A", clock: clock, hub: hub)
        let b = try DeviceLib(dir: dir, device: "DEVICE_B", clock: clock, hub: hub)
        let parent = try await a.writer.createTask(TaskDraft(title: "Trip"))
        let child = try await a.writer.createTask(TaskDraft(title: "Passport", parentTaskId: parent))
        let before = DeviceBackup.json(try await a.state())

        clock.advance(60)
        try await a.writer.archiveTask(id: child)
        try await a.writer.archiveTask(id: parent)
        try await DeviceLib.sync(a, b)

        let summary = try await a.writer.restore(backup: before)
        XCTAssertEqual(summary.text, "Nothing new to add. 2 tasks in the file are deleted or archived, so not in your lists. To bring one back, open Browse, then Archived.")

        let all = try a.ctx.fetch(FetchDescriptor<TaskEntity>())
        XCTAssertEqual(Set(ArchivedTasksView.archived(all).map(\.title)), ["Trip", "Passport"])
        // the subtask brings its deleted parent, or it would stay hidden
        XCTAssertEqual(ArchivedTasksView.toRestore(child, in: all), [child, parent])

        clock.advance(86_400)
        for id in [child, parent] { try await a.writer.unarchiveTask(id: id) }
        try await DeviceLib.sync(a, b)
        try await DeviceLib.sync(b, a)
        for lib in [a, b] {
            XCTAssertEqual(lib.task(parent)?.isArchived, false, lib.device)
            XCTAssertEqual(lib.task(child)?.isArchived, false, lib.device)
        }
    }

    /// Start clean or a recovery makes a new library with copies of its own: the older ones stay reachable.
    func testEveryCopyOnThePhoneCanBeListedNewestFirstAndAnUnreadableOneIsPassedOver() async throws {
        let a = try lib("DEVICE_A")
        let clock = TestClock(toronto(2099, 2, 1))
        let keeper = BackupKeeper(root: dir.appendingPathComponent("Backups"),
                                  defaults: try XCTUnwrap(UserDefaults(suiteName: dir.lastPathComponent)), clock: { clock.date })
        let id = try await a.writer.createTask(TaskDraft(title: "Old life"))
        await keeper.run(libraryId: "old") { try await a.state() }
        clock.advance(3600)
        try await a.writer.updateTask(id: id, TaskPatch(title: "New life"))
        await keeper.run(libraryId: "new") { try await a.state() }

        XCTAssertEqual(keeper.allCopies().map(\.date), [clock.date, clock.date.addingTimeInterval(-3600)])
        XCTAssertEqual(keeper.allCopies().map { BackupKeeper.taskCount(of: $0) }, [1, 1])
        XCTAssertEqual(keeper.newest(preferring: "old")?.date, clock.date.addingTimeInterval(-3600))

        try Data("rubbish".utf8).write(to: XCTUnwrap(keeper.copies(of: "old").last))
        XCTAssertEqual(keeper.newest(preferring: "old")?.date, clock.date)
    }

    func testAFileThatIsNotABackupChangesNothingAndSaysSo() async throws {
        let a = try lib("DEVICE_A")
        for (text, message) in [
            ("hello", "This is not a Tallyx backup file."),
            (#"{"type":"tallyx-backup","version":9,"tasks":[],"categories":[],"tags":[]}"#, "made by a newer Tallyx"),
        ] {
            do {
                _ = try await a.writer.restore(backup: Data(text.utf8))
                XCTFail("restored \(text)")
            } catch { XCTAssertTrue(error.localizedDescription.contains(message), error.localizedDescription) }
        }
        XCTAssertEqual(a.tasks.count, 0)
    }

    func testTheCSVIsTheWebs() async throws {
        let a = try lib("DEVICE_A")
        _ = try await a.writer.restore(backup: fixture("backup-export.json"))
        let csv = TaskCSV.build(try await a.state(), timeZone: TimeZone(identifier: "UTC")!)
        XCTAssertEqual(csv, String(decoding: try fixture("backup-export.csv"), as: UTF8.self))
    }

    // MARK: - Automatic backup and the day limit

    private final class Now { var date = toronto(2099, 2, 1) }

    private func keeper(_ now: Now, root: URL? = nil) throws -> BackupKeeper {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: dir.lastPathComponent))
        return BackupKeeper(root: root ?? dir.appendingPathComponent("copies"), defaults: defaults, clock: { now.date })
    }

    private func filled() async throws -> State {
        let a = try lib("DEVICE_A")
        _ = try await a.writer.restore(backup: fixture("backup-export.json"))
        return try await a.state()
    }

    /// A folder that cannot be made: a file is in the way.
    private func blocked() throws -> URL {
        let file = dir.appendingPathComponent("in-the-way")
        try Data().write(to: file)
        return file
    }

    func testAnUnchangedLibraryIsConfirmedNotCopiedAgainAndDoesNotWarn() async throws {
        let now = Now(), state = try await filled()
        let keeper = try keeper(now)
        await keeper.run(libraryId: "L") { state }
        now.date.addTimeInterval(72 * 3600)
        await keeper.run(libraryId: "L") { state }
        XCTAssertEqual(keeper.copies(of: "L").count, 1)
        XCTAssertNil(keeper.overdue)
        XCTAssertEqual(keeper.lastOkAt, now.date)
        // after Start clean the new, empty library is still offered the old one's copy
        let empty = try await lib("DEVICE_C").state()
        await keeper.run(libraryId: "a-new-library") { empty }
        XCTAssertTrue(keeper.hasCopy(preferring: "a-new-library"))
        XCTAssertEqual(keeper.newestCopy(preferring: "a-new-library"), try Data(contentsOf: keeper.copies(of: "L")[0]))
    }

    func testADayOfFailuresWarnsWithTheLastGoodTimeAndASuccessClearsIt() async throws {
        let now = Now(), state = try await filled()
        try await keeper(now).run(libraryId: "L") { state }
        let good = now.date
        let failing = try keeper(now, root: blocked())
        now.date.addTimeInterval(24 * 3600)
        await failing.run(libraryId: "L") { state }
        XCTAssertNil(failing.overdue)
        now.date.addTimeInterval(1)
        await failing.run(libraryId: "L") { state }
        XCTAssertEqual(failing.overdue, BackupKeeper.Overdue(lastOkAt: good))
        XCTAssertNotNil(failing.failure)

        let working = try keeper(now)
        await working.run(libraryId: "L") { state }
        XCTAssertNil(working.overdue)
    }

    func testAnEmptyLibraryNeverWarnsAndANewOneGetsADay() async throws {
        let now = Now()
        let empty = try await lib("DEVICE_B").state()
        let failing = try keeper(now, root: blocked())
        await failing.run(libraryId: "L") { empty }
        now.date.addTimeInterval(72 * 3600)
        await failing.run(libraryId: "L") { empty }
        XCTAssertNil(failing.overdue)

        let state = try await filled()
        await failing.run(libraryId: "L") { state }
        XCTAssertNil(failing.overdue)
        now.date.addTimeInterval(25 * 3600)
        await failing.run(libraryId: "L") { state }
        XCTAssertEqual(failing.overdue, BackupKeeper.Overdue(lastOkAt: nil))
    }

}

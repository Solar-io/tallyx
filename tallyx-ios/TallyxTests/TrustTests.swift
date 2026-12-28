import XCTest
@testable import Tallyx
import TallyxCore

/// What the app does so that nothing is lost or silently fails.
@MainActor
final class TrustTests: XCTestCase {
    func testAQuickAddDraftIsKeptPerLibraryUntilThrownAway() throws {
        let suite = "trust-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        QuickAddDraft(title: "Call the bank", notes: "about Friday").store("a", in: defaults)
        XCTAssertEqual(QuickAddDraft.load("a", from: defaults), QuickAddDraft(title: "Call the bank", notes: "about Friday"))
        XCTAssertEqual(QuickAddDraft.load("b", from: defaults), QuickAddDraft())
        QuickAddDraft().store("a", in: defaults)
        XCTAssertEqual(QuickAddDraft.load("a", from: defaults), QuickAddDraft())
    }

    func testAReminderThatWouldStaySilentIsWarnedAbout() {
        XCTAssertEqual(ReminderWarning.current(hasFutureReminder: true, status: .denied, remindersOn: true), .refused)
        XCTAssertEqual(ReminderWarning.current(hasFutureReminder: true, status: .authorized, remindersOn: false), .switchedOff)
        XCTAssertNil(ReminderWarning.current(hasFutureReminder: true, status: .authorized, remindersOn: true))
        XCTAssertNil(ReminderWarning.current(hasFutureReminder: true, status: .notDetermined, remindersOn: true), "not answered is not refused")
        XCTAssertNil(ReminderWarning.current(hasFutureReminder: false, status: .denied, remindersOn: false))
    }

    func testAFailedChangeSaysWhatFailedAndWhatToDo() async throws {
        let dir = try makeTempDir("trust")
        defer { try? FileManager.default.removeItem(at: dir) }
        let suite = "trust-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let registry = LibraryRegistry(defaults: defaults, supportDirectory: dir, hasServerSession: { false },
                                       serverStoreHasRows: { _ in false })
        let session = LibrarySession(registry: registry, server: ServerHooks(push: {}, fullSync: {}), reminders: { nil },
                                     onActivate: { _, _ in })

        let worked = await session.attempt("change the task") {}
        XCTAssertTrue(worked)
        XCTAssertNil(session.notice)
        let failed = await session.attempt("change the task") { try await session.writer.setCompleted(id: "gone", true) }
        XCTAssertFalse(failed)
        XCTAssertEqual(session.notice, "Could not change the task. No record with id gone. Try again. If it keeps happening, close and reopen Tallyx, or use Settings, Report a problem.")
    }

    func testOnlyAnExistingAccountOrAServerBuildOffersTheServer() throws {
        let dir = try makeTempDir("trust")
        defer { try? FileManager.default.removeItem(at: dir) }
        func registry(session: Bool, rows: Bool) -> LibraryRegistry {
            LibraryRegistry(supportDirectory: dir, hasServerSession: { session }, serverStoreHasRows: { _ in rows })
        }
        XCTAssertFalse(registry(session: false, rows: false).offersServerSignIn(buildSwitch: false))
        XCTAssertTrue(registry(session: true, rows: false).offersServerSignIn(buildSwitch: false))
        XCTAssertTrue(registry(session: false, rows: true).offersServerSignIn(buildSwitch: false))
        XCTAssertTrue(registry(session: false, rows: false).offersServerSignIn(buildSwitch: true))
    }
}

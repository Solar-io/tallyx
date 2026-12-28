import Foundation
import Testing
import DevsyncCore
@testable import TallyxCore

/// The web's tests/unit/devsync-bring.test.ts, over states alone: what bringing this device's library into
/// the joined one writes.
private let tasks = TallyxSchema.tasks

/// Stamps are milliseconds, and each write is later than the one before.
private final class Clock { var ms = 1_800_000_000_000 }

private struct Lib {
    var state = State()
    let device: String
    let clock: Clock

    @discardableResult
    mutating func write(_ ops: [Op]) -> [Change] {
        var made: [Change] = []
        for op in ops {
            clock.ms += 1
            let change = try! buildChange(state: state, schema: TallyxSchema.schema, device: device,
                                          h: encodeHlc(l: clock.ms, c: 0, device: device), op: op, vvSelf: 0)
            mergeChange(&state, change, schema: TallyxSchema.schema)
            made.append(change)
        }
        return made
    }

    mutating func add(_ id: String, _ title: String, _ more: [Key: JSON] = [:]) {
        var f: [Key: JSON] = [
            "title": .string(title), "notes": .null, "isCompleted": .bool(false), "completedAt": .null,
            "isArchived": .bool(false), "archivedAt": .null, "createdAt": .string("2026-12-01T00:00:00.000Z"),
            "updatedAt": .string("2026-12-01T00:00:00.000Z"),
        ]
        f.merge(more) { _, new in new }
        write([.create(coll: tasks, id: Key(id), fields: f)])
    }

    /// An edit as the writer makes it, with its version registers.
    mutating func edit(_ id: String, _ fields: [Key: JSON]) {
        var f = fields
        f.merge(KeepBoth.versionFields(state.colls[tasks]?[Key(id)], device: device, edit: f)) { _, new in new }
        write([.edit(coll: tasks, id: Key(id), fields: f)])
    }

    mutating func tick(_ id: String, _ done: Bool = true) {
        edit(id, ["isCompleted": .bool(done), "completedAt": done ? .string("2026-12-27T10:00:00.000Z") : .null])
    }

    mutating func delete(_ id: String) {
        write(KeptEdits.deleting([(tasks, Key(id))], in: state))
    }

    /// Another device of the same library: the same records and history.
    func fork(_ device: String) -> Lib { Lib(state: state, device: device, clock: clock) }

    /// Brings `from` in, then does it again, which must write nothing.
    mutating func bring(_ from: Lib) {
        let before = from.state
        write(BringMerge.plan(from: from.state, fromId: "old", into: state, device: device))
        #expect(BringMerge.plan(from: from.state, fromId: "old", into: state, device: device).isEmpty)
        #expect(from.state == before)
    }

    var rows: [String: RowJSON] { TaskRegisters.project(state)[tasks] ?? [:] }
    var lines: [String] {
        rows.values.map { "\($0["title"]!.stringValue!): \(notesPlainText($0["notes"]) ?? "")" }.sorted()
    }
    func done(_ id: String) -> Bool { rows[id]?["isCompleted"] == JSON.bool(true) }
}

private func pair(_ make: (inout Lib) -> Void) -> (phone: Lib, mac: Lib) {
    var phone = Lib(device: "phone000", clock: Clock())
    make(&phone)
    return (phone, phone.fork("mac00000"))
}

@Test func aTickAndANoteSurviveALaterChangeOnTheMac() {
    var (phone, mac) = pair { $0.add("t1", "Buy milk") }
    phone.tick("t1")
    phone.edit("t1", ["notes": .string("oat")])
    mac.edit("t1", ["title": .string("Buy oat milk")])
    mac.bring(phone)
    #expect(mac.lines == ["Buy oat milk: oat"])
    #expect(mac.done("t1"))
}

@Test(arguments: [true, false]) func twoNotesBecomeOneConflictCopy(macLast: Bool) throws {
    var (phone, mac) = pair { $0.add("t1", "Plan") }
    if macLast {
        phone.edit("t1", ["notes": .string("older")]); mac.edit("t1", ["notes": .string("newer")])
    } else {
        mac.edit("t1", ["notes": .string("older")]); phone.edit("t1", ["notes": .string("newer")])
    }
    mac.bring(phone)
    #expect(mac.lines == ["Plan (conflict copy): older", "Plan: newer"])
    // A copy that was deleted is not made again.
    mac.delete(try #require(mac.rows.keys.first { $0 != "t1" }))
    mac.bring(phone)
    #expect(mac.lines == ["Plan: newer"])
}

@Test func noConflictCopyForANoteWrittenOverThisOne() {
    var phone = Lib(device: "phone000", clock: Clock())
    phone.add("t1", "Plan")
    phone.edit("t1", ["notes": .string("first draft")])
    var mac = phone.fork("mac00000")
    mac.edit("t1", ["notes": .string("second draft")])
    mac.bring(phone)
    #expect(mac.lines == ["Plan: second draft"])
}

@Test func anEmptiedNoteDoesNotReplaceAWrittenOne() {
    var (phone, mac) = pair { $0.add("t1", "Plan") }
    phone.edit("t1", ["notes": .string("keep me")])
    mac.edit("t1", ["notes": .null])
    mac.bring(phone)
    #expect(mac.lines == ["Plan: keep me"])
}

@Test func anUntickMadeAfterTheTickWins() {
    var (phone, mac) = pair { $0.add("t1", "A") }
    phone.tick("t1")
    mac.tick("t1")
    phone.tick("t1", false)
    mac.bring(phone)
    #expect(!mac.done("t1"))
}

@Test func dueDatePriorityTagsAndDeleteAreCarried() {
    var (phone, mac) = pair {
        $0.write([.create(coll: TallyxSchema.tags, id: "g1", fields: ["name": .string("home")])])
        $0.add("t1", "A")
    }
    phone.edit("t1", ["dueDate": .string("2027-01-02"), "dueTime": .null, "priority": .string("high"),
                      TallyxSchema.tagRegister("g1"): .bool(true), "isArchived": .bool(true),
                      "archivedAt": .string("2026-12-27T10:00:00.000Z")])
    mac.bring(phone)
    let row = mac.rows["t1"]!
    #expect(row["dueDate"]?.stringValue == "2027-01-02")
    #expect(row["priority"]?.stringValue == "high")
    #expect(row["tagIds"]?.arrayValue?.compactMap(\.stringValue) == ["g1"])
    #expect(row["isArchived"]?.boolValue == true)
}

@Test func whatTheMacDeletedStaysDeletedAndItsNoteIsKept() {
    var (phone, mac) = pair { $0.add("t1", "Untouched"); $0.add("t2", "Noted"); $0.add("t3", "Parent") }
    phone.edit("t2", ["notes": .string("do not lose")])
    phone.add("s1", "New step", ["parentTaskId": .string("t3")])
    mac.delete("t1"); mac.delete("t2"); mac.delete("t3")
    mac.bring(phone)
    #expect(mac.lines == ["New step (deleted, edit kept): ", "Noted (deleted, edit kept): do not lose"])
}

@Test func aDeleteMadeHereIsCarriedUnlessTheMacChangedTheTaskSince() {
    var (phone, mac) = pair { $0.add("t1", "Gone"); $0.add("t2", "Still wanted") }
    phone.delete("t1"); phone.delete("t2")
    mac.edit("t2", ["notes": .string("wait")])
    mac.bring(phone)
    #expect(mac.lines == ["Still wanted: wait"])
}

private func repeating(_ series: String) -> [Key: JSON] {
    ["recurrence": .object(["pattern": .string("daily"), "interval": .number(1)]), "seriesId": .string(series),
     "seriesEndedAt": .null]
}

@Test func aSeriesGetsNoSecondOpenTaskAndKeepsItsNote() {
    var (phone, mac) = pair { $0.add("r1", "Water", repeating("ser")) }
    phone.tick("r1"); phone.add("next-phone", "Water", repeating("ser"))
    phone.edit("next-phone", ["notes": .string("rain water")])
    mac.tick("r1"); mac.add("next-mac", "Water", repeating("ser"))
    mac.bring(phone)
    #expect(mac.rows.keys.sorted() == ["next-mac", "r1"])
    #expect(notesPlainText(mac.rows["next-mac"]!["notes"]) == "rain water")
}

@Test func subtasksOfACopyThatIsNotAddedKeepTheirNotes() {
    var (phone, mac) = pair { $0.add("r1", "Water", repeating("ser")) }
    phone.tick("r1"); phone.add("next-phone", "Water", repeating("ser"))
    phone.add("step-phone", "Fill can", ["parentTaskId": .string("next-phone"), "notes": .string("blue can")])
    phone.add("new-step", "Feed", ["parentTaskId": .string("next-phone")])
    mac.tick("r1"); mac.add("next-mac", "Water", repeating("ser"))
    mac.add("step-mac", "Fill can", ["parentTaskId": .string("next-mac")])
    mac.bring(phone)
    #expect(mac.rows.keys.sorted() == ["new-step", "next-mac", "r1", "step-mac"])
    #expect(notesPlainText(mac.rows["step-mac"]!["notes"]) == "blue can")
    #expect(mac.rows["new-step"]!["parentTaskId"]?.stringValue == "next-mac")
}

@Test func aTaskTheMacCompletedIsNotReopenedByALaterRename() {
    var (phone, mac) = pair { $0.add("r1", "Water", repeating("ser")) }
    mac.tick("r1"); mac.add("next", "Water", repeating("ser"))
    phone.edit("r1", ["title": .string("Water the plants")])
    mac.bring(phone)
    #expect(mac.done("r1"))
    #expect(mac.rows["r1"]!["title"]?.stringValue == "Water the plants")
}

@Test func aMoveThatWaitedForANewParentMakesNoLoop() {
    var (phone, mac) = pair { $0.add("a", "A"); $0.add("b", "B") }
    phone.add("n", "N", ["parentTaskId": .string("b")])
    phone.edit("a", ["parentTaskId": .string("n")])
    mac.edit("b", ["parentTaskId": .string("a")])
    mac.bring(phone)
    // In a loop, all three would be hidden.
    #expect(mac.rows.keys.sorted() == ["a", "b", "n"])
    #expect(mac.rows["a"]?["parentTaskId"]?.stringValue == nil)
}

@Test func runningItAgainWritesNothingAndAddsNoTask() {
    var (phone, mac) = pair { $0.add("t1", "Plan"); $0.add("t2", "Old") }
    phone.tick("t1")
    phone.edit("t1", ["notes": .string("here")])
    phone.edit("t2", ["notes": .string("kept")])
    phone.add("n", "New")
    mac.edit("t1", ["notes": .string("there")])
    mac.delete("t2")
    mac.write(BringMerge.plan(from: phone.state, fromId: "old", into: mac.state, device: mac.device))
    // t1, its conflict copy, the new task, the kept copy of the deleted one
    #expect(mac.rows.count == 4)
    let once = mac.state
    let again = BringMerge.plan(from: phone.state, fromId: "old", into: mac.state, device: mac.device)
    #expect(again.isEmpty)
    mac.write(again)
    #expect(mac.state == once)
    #expect(mac.rows.count == 4)
}

@Test func aTickStaysWhenTheOpenCopyWasWrittenLaterButNeverUnticked() {
    let clock = Clock()
    var phone = Lib(device: "phone000", clock: clock)
    phone.add("t1", "A")
    phone.tick("t1")
    // The Mac got the task afterwards, from an older file.
    var mac = Lib(device: "mac00000", clock: clock)
    mac.add("t1", "A")
    mac.bring(phone)
    #expect(mac.done("t1"))
}

@Test func anUntickDoesNotReopenARepeatingTaskWhoseNextCopyIsOpen() {
    var (phone, mac) = pair { $0.add("r1", "Water", repeating("ser")) }
    mac.tick("r1"); mac.add("next", "Water", repeating("ser"))
    phone.tick("r1")
    phone.tick("r1", false)
    mac.bring(phone)
    #expect(mac.done("r1"))
    #expect(mac.rows.values.filter { $0["isCompleted"]?.boolValue != true }.count == 1)
}

@Test func anEditMadeOnTheMacAfterTheBringWinsOverWhatWasBrought() {
    var (phone, mac) = pair { $0.add("t1", "Plan") }
    phone.tick("t1")
    phone.edit("t1", ["title": .string("Plan (phone)"), "notes": .string("brought")])
    // The joined library on this phone, and the Mac, which has not received what was brought.
    var joined = mac.fork("joined00")
    let brought = joined.write(BringMerge.plan(from: phone.state, fromId: "old", into: joined.state, device: joined.device))
    mac.tick("t1", false)
    mac.edit("t1", ["title": .string("Plan (Mac)"), "notes": .string("after")])
    for change in brought { mergeChange(&mac.state, change, schema: TallyxSchema.schema) }
    for name in ["title", "notes", "completion"] {
        let reg = mac.state.colls[tasks]!["t1"]!.fields[Key(name)]!
        mergeChange(&joined.state, Change(coll: tasks, id: "t1", fields: [Key(name): reg]), schema: TallyxSchema.schema)
    }
    for side in [mac, joined] {
        #expect(side.rows["t1"]?["title"]?.stringValue == "Plan (Mac)")
        #expect(notesPlainText(side.rows["t1"]?["notes"]) == "after")
        #expect(!side.done("t1"))
    }
}


@Test func restoringAnOlderBackupDoesNotUndoLaterChanges() throws {
    let clock = Clock()
    var phone = Lib(device: "phone000", clock: clock)
    phone.add("t1", "Old name")
    phone.add("t2", "Delete me")
    let backup = """
    {"type": "tallyx-backup", "version": 2, "categories": [], "tags": [], "tasks": [
      {"id": "t1", "title": "Old name", "createdAt": "2026-12-01T00:00:00.000Z", "updatedAt": "2026-12-01T00:00:00.000Z"},
      {"id": "t2", "title": "Delete me", "createdAt": "2026-12-01T00:00:00.000Z", "updatedAt": "2026-12-01T00:00:00.000Z"}
    ]}
    """
    phone.edit("t1", ["title": .string("New name")])
    phone.delete("t2")
    // The Mac is filled from the backup after those changes were made.
    var mac = Lib(device: "mac00000", clock: clock)
    clock.ms += 1_000
    mac.write(try DeviceRestore.plan(Data(backup.utf8), into: mac.state, now: Date(timeIntervalSince1970: Double(clock.ms) / 1000)).ops)
    mac.bring(phone)
    #expect(mac.lines == ["New name: "])
}

@Test func anEditAfterARestoreLeavesTheOtherRestoredValuesOld() throws {
    let clock = Clock()
    var phone = Lib(device: "phone000", clock: clock)
    phone.add("t1", "Star me")
    let backup = """
    {"type": "tallyx-backup", "version": 2, "categories": [], "tags": [], "tasks": [
      {"id": "t1", "title": "Star me", "createdAt": "2026-12-01T00:00:00.000Z", "updatedAt": "2026-12-01T00:00:00.000Z"}
    ]}
    """
    phone.edit("t1", ["isImportant": .bool(true), "priority": .string("high")])
    var mac = Lib(device: "mac00000", clock: clock)
    clock.ms += 1_000
    mac.write(try DeviceRestore.plan(Data(backup.utf8), into: mac.state, now: Date(timeIntervalSince1970: Double(clock.ms) / 1000)).ops)
    clock.ms += 1_000
    // An edit on the restored side, which also moves the task's `updatedAt`.
    mac.edit("t1", ["notes": .string("seen"), "updatedAt": .string(TaskRegisters.iso(Date(timeIntervalSince1970: Double(clock.ms) / 1000)))])
    mac.bring(phone)
    #expect(mac.rows["t1"]?["isImportant"]?.boolValue == true)
    #expect(mac.rows["t1"]?["priority"]?.stringValue == "high")
    #expect(mac.lines == ["Star me: seen"])
}

@Test func noConflictCopySayingWhatTheTaskAlreadySays() {
    var (phone, mac) = pair { $0.add("t1", "Plan") }
    mac.edit("t1", ["notes": .string("one")])
    // This library had the two texts the other way round, so its own copy holds the Mac's note.
    phone.add("c1", "Plan (conflict copy)", ["notes": .string("one")])
    phone.edit("t1", ["notes": .string("two")])
    mac.bring(phone)
    #expect(mac.lines == ["Plan (conflict copy): one", "Plan: two"])
}

@Test func aConflictCopyThePersonChangedIsKept() {
    var (phone, mac) = pair { $0.add("t1", "Plan") }
    mac.edit("t1", ["notes": .string("one")])
    phone.add("c1", "Plan (conflict copy)", ["notes": .string("one")])
    phone.edit("t1", ["notes": .string("two")])
    phone.edit("c1", ["isImportant": .bool(true)])
    mac.bring(phone)
    #expect(mac.rows["c1"]?["isImportant"] == JSON.bool(true))
}

@Test func noSecondCopyOfATextThatACopyAlreadyHolds() {
    var (phone, mac) = pair { $0.add("t1", "Plan") }
    mac.add("c1", "Plan (conflict copy)", ["notes": .string("older")])
    phone.edit("t1", ["notes": .string("older")])
    mac.edit("t1", ["notes": .string("newer")])
    mac.bring(phone)
    #expect(mac.lines == ["Plan (conflict copy): older", "Plan: newer"])
}

@Test func saysHowManyConflictCopiesAndKeptEditsWereMade() {
    var (phone, mac) = pair { $0.add("t1", "Plan"); $0.add("t2", "Gone") }
    phone.edit("t1", ["notes": .string("here")])
    phone.edit("t2", ["notes": .string("kept")])
    mac.edit("t1", ["notes": .string("there")])
    mac.delete("t2")
    let ops = BringMerge.plan(from: phone.state, fromId: "old", into: mac.state, device: mac.device)
    #expect(BringMerge.message(for: ops) == "Your tasks came across, with 1 conflict copy and 1 kept edit. Look for \"(conflict copy)\" and \"(deleted, edit kept)\" in the titles.")
    #expect(BringMerge.message(for: []) == nil)
}

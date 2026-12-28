import Foundation
import DevsyncCore

/// "Bring the tasks on this device too": the writes that put the library in use before a join into the
/// joined one. The web's src/lib/devsync/bring.ts, and the same rule.
///
/// What the joined library has never held is added. A task both hold is merged FIELD BY FIELD, the later
/// write winning, and:
///  - notes are never lost: an empty note does not replace a written one, and of two different texts the
///    other becomes a "(conflict copy)", unless the winner's history shows it was written over it;
///  - a tick stays, unless the open copy was un-ticked after it was made;
///  - a repeating series never gets a second open task;
///  - a task deleted in the joined library stays deleted; what was written on it here and the delete did
///    not have is kept as "(deleted, edit kept)";
///  - a task deleted here is deleted there if nothing was done to it since and it holds no other note.
///
/// Every write goes in one `Engine.write`, so it is all saved or none of it, and a second run writes nothing.
public enum BringMerge {
    private static let groups = TallyxSchema.schema.collections[TallyxSchema.tasks]!.groups
    /// Everything a person can change. `createdAt` and `updatedAt` follow from the rest.
    private static let registers = [
        "title", "notes", "categoryId", "parentTaskId", "priority", "difficulty", "duration", "isImportant",
        "reminderAt", "sortOrder", "subtaskSettings", "completion", "archive", "due", "series",
    ]
    /// What a task says, as opposed to where it sits and whether it is done: a change to it outlives a delete.
    private static let content = ["title", "notes", "categoryId", "priority", "difficulty", "duration", "isImportant", "reminderAt", "due"]
    private static let samplePrefix = "sample_"

    private static func members(_ register: String) -> [Key] {
        groups[Key(register)] ?? [Key(register)]
    }

    private static func text(_ notes: JSON?) -> String {
        var s = Substring(notesPlainText(notes) ?? "")
        while s.last?.isWhitespace == true { s.removeLast() }
        return String(s)
    }

    private static func tagIds(_ row: RowJSON) -> Set<String> {
        Set((row["tagIds"]?.arrayValue ?? []).compactMap(\.stringValue))
    }

    private static func tagRegisters(_ rows: RowJSON...) -> [String] {
        rows.reduce(into: Set<String>()) { $0.formUnion(tagIds($1)) }.sorted().map { TallyxSchema.tagPrefix + $0 }
    }

    private static func hasTag(_ row: RowJSON, _ register: String) -> Bool {
        tagIds(row).contains(String(register.dropFirst(TallyxSchema.tagPrefix.count)))
    }

    private static func differs(_ register: String, _ a: RowJSON, _ b: RowJSON) -> Bool {
        if register.hasPrefix(TallyxSchema.tagPrefix) { return hasTag(a, register) != hasTag(b, register) }
        if register == "notes" { return text(a["notes"]) != text(b["notes"]) }
        return members(register).contains { (a[$0] ?? .null) != (b[$0] ?? .null) }
    }

    /// A register's stamp. A value the record was made with (restored from a file, say) is only as new as
    /// the row said it was then.
    private static func stamp(_ rec: RecordState?, _ register: String) -> String {
        guard let at = rec?.fields[Key(register)]?.hlc else { return "" }
        // A record made again later (restored over a delete by an older app) has an `asOf` of its first life.
        let born = rec?.fields[TallyxSchema.asOf]
        let made = born?.hlc == rec?.alive?.hlc ? born?.value : nil
        guard at == rec?.alive?.hlc, let was = (made ?? recordValues(rec)["updatedAt"])?.stringValue,
              let date = ServerDate.parse(was) else { return at }
        return min(at, encodeHlc(l: max(0, Int((date.timeIntervalSince1970 * 1000).rounded())), c: 0, device: "--------"))
    }

    private static func isOpen(_ row: RowJSON) -> Bool {
        row["isCompleted"] != .bool(true) && row["isArchived"] != .bool(true)
    }

    private static func openRepeat(_ row: RowJSON) -> Bool {
        (row["recurrence"] ?? .null) != .null && row["seriesId"]?.stringValue != nil && isOpen(row)
    }

    /// Un-ticked by a person at some time after the task was made.
    private static func unticked(_ row: RowJSON, _ rec: RecordState?) -> Bool {
        guard row["isCompleted"] != .bool(true), let made = rec?.alive?.hlc else { return false }
        return stamp(rec, "completion") > made
    }

    /// Whether `winner` had the losing notes before it was changed (the version registers of `KeepBoth`).
    private static func hadSeen(_ winner: RecordState?, _ loser: RecordState?, _ words: String) -> Bool {
        for (name, reg) in loser?.fields ?? [:] {
            guard name.value.hasPrefix("nv."), text(reg.value.objectValue?["t"]) == words else { continue }
            let device = Key(String(name.value.dropFirst(3)))
            if (winner?.fields[name]?.hlc ?? "") > reg.hlc { return true }
            for (other, v) in winner?.fields ?? [:] where other.value.hasPrefix("nv.") {
                if (v.value.objectValue?["s"]?.objectValue?[device]?.stringValue ?? "") >= reg.hlc { return true }
            }
        }
        return false
    }

    /// A task as the registers that make it, for a copy of it.
    private static func fields(_ row: RowJSON) -> [Key: JSON] {
        var f = row
        f["id"] = nil
        f["tagIds"] = nil
        for t in tagIds(row) { f[TallyxSchema.tagRegister(t)] = .bool(true) }
        // A second series or reminder would act twice.
        for name in ["reminderAt", "recurrence", "seriesId", "seriesEndedAt"] { f[Key(name)] = .null }
        return f
    }

    /// A title without the marks of the copies made of it.
    private static func baseTitle(_ title: String) -> String {
        title.hasSuffix(KeepBoth.suffix) ? baseTitle(String(title.dropLast(KeepBoth.suffix.count))) : title
    }

    /// What to tell the person after `ops` were written: how many copies stand beside their tasks. nil: none.
    public static func message(for ops: [Op]) -> String? {
        let titles: [String] = ops.compactMap {
            if case .create(let coll, _, let fields) = $0, coll == TallyxSchema.tasks { return fields["title"]?.stringValue }
            return nil
        }
        let conflicts = titles.filter { $0.hasSuffix(KeepBoth.suffix) }.count
        let kept = titles.filter { $0.hasSuffix(KeptEdits.suffix) }.count
        var parts: [String] = [], marks: [String] = []
        if conflicts > 0 {
            parts.append("\(conflicts) conflict \(conflicts == 1 ? "copy" : "copies")")
            marks.append("\"\(KeepBoth.suffix.trimmingCharacters(in: .whitespaces))\"")
        }
        if kept > 0 {
            parts.append("\(kept) kept \(kept == 1 ? "edit" : "edits")")
            marks.append("\"\(KeptEdits.suffix.trimmingCharacters(in: .whitespaces))\"")
        }
        if parts.isEmpty { return nil }
        return "Your tasks came across, with \(parts.joined(separator: " and ")). Look for \(marks.joined(separator: " and ")) in the titles."
    }

    /// The writes that bring `source` into `target`. `device` is the joined library's sync id.
    public static func plan(from source: State, fromId: String, into target: State, device: String, now: Date = Date()) -> [Op] {
        let tasks = TallyxSchema.tasks
        let from = StateReader(source), to = StateReader(target)
        let stampNow = JSON.string(TaskRegisters.iso(now))
        var ops: [Op] = []

        // Lists and tags first: the tasks refer to them. One the joined library has held is left as it is.
        var here: [Key: Set<String>] = [:]
        for coll in [TallyxSchema.categories, TallyxSchema.tags] {
            here[coll] = Set((target.colls[coll] ?? [:]).keys.map(\.value).filter { to.visible(coll, $0) })
            for (id, rec) in source.colls[coll] ?? [:] where DevsyncCore.isVisible(rec) && target.colls[coll]?[id] == nil {
                ops.append(.create(coll: coll, id: id, fields: recordValues(rec)))
                here[coll]!.insert(id.value)
            }
        }

        var rows: [String: RowJSON] = [:]
        for (id, _) in target.colls[tasks] ?? [:] { rows[id.value] = TaskRegisters.row(coll: tasks, id: id.value, reader: to) }

        // Examples have fixed ids, which the other library may use for its own: unless it is the very same
        // task (made at the same moment), an edited one gets an id of its own.
        func untouched(_ id: String, _ row: RowJSON) -> Bool { id.hasPrefix(samplePrefix) && row["updatedAt"] == row["createdAt"] }
        func renamed(_ id: String) -> String {
            guard id.hasPrefix(samplePrefix), let theirs = to.rec(tasks, id),
                  let row = TaskRegisters.row(coll: tasks, id: id, reader: from), !untouched(id, row) else { return id }
            return recordValues(theirs)["createdAt"] == row["createdAt"] ? id : "\(id)_\(fromId)"
        }
        var mine: [String: (row: RowJSON, rec: RecordState)] = [:]
        for (key, rec) in source.colls[tasks] ?? [:] {
            guard var row = TaskRegisters.row(coll: tasks, id: key.value, reader: from) else { continue }
            let id = renamed(key.value)
            row["id"] = .string(id)
            if let p = row["parentTaskId"]?.stringValue { row["parentTaskId"] = .string(renamed(p)) }
            mine[id] = (row, rec)
        }
        // Parents before their subtasks.
        func depth(_ id: String) -> Int {
            var n = 0
            var p = mine[id]?.row["parentTaskId"]?.stringValue
            while let cur = p, n < mine.count { n += 1; p = mine[cur]?.row["parentTaskId"]?.stringValue }
            return n
        }
        let order = mine.keys.sorted { (depth($0), $0) < (depth($1), $1) }

        func openInSeries(_ series: String?, not: String) -> String? {
            rows.filter { $0.key != not && $0.value["seriesId"]?.stringValue == series && isOpen($0.value) }.keys.sorted().first
        }
        func edit(_ id: String, _ changed: [Key: JSON]) {
            var f = changed
            f["updatedAt"] = stampNow
            let versions = KeepBoth.versionFields(to.rec(tasks, id), device: device, edit: f)
            f.merge(versions) { _, new in new }
            ops.append(.edit(coll: tasks, id: Key(id), fields: f))
        }
        /// A copy that says what the task itself cannot. Made once, ever.
        func keepCopy(_ id: String, _ values: [Key: JSON]) {
            guard rows[id] == nil, to.rec(tasks, id) == nil else { return }
            var f = values
            f["updatedAt"] = stampNow
            ops.append(.create(coll: tasks, id: Key(id), fields: f))
            var row = f
            row["id"] = .string(id)
            row["tagIds"] = .array([])
            rows[id] = row
        }
        /// Whether some conflict copy of a task called `title` already holds these notes, under whatever id.
        func copyHeld(_ title: JSON?, _ notes: JSON) -> Bool {
            let base = baseTitle(title?.stringValue ?? ""), words = text(notes)
            return rows.values.contains {
                let other = $0["title"]?.stringValue ?? ""
                return other != base && baseTitle(other) == base && text($0["notes"]) == words
            }
        }
        func keepConflict(_ id: String, _ task: RowJSON, title: JSON?, notes: JSON) {
            if copyHeld(title, notes) { return }
            var f = fields(task)
            f["title"] = .string((title?.stringValue ?? "") + KeepBoth.suffix)
            f["notes"] = notes
            keepCopy(copyId(recordId: id, loserHlc: "bring|" + text(notes)), f)
        }

        /// Whether task `id` is `from` or one of its ancestors, so putting `id` under `from` would make a loop.
        func isUnder(_ from: String, _ id: String) -> Bool {
            var up: String? = from
            var seen: Set<String> = []
            while let u = up, u != id, seen.insert(u).inserted { up = rows[u]?["parentTaskId"]?.stringValue }
            return up == id
        }

        /// Both libraries hold the task. Returns a parent it moved under here that the other has yet to receive.
        func merge(_ id: String) -> String? {
            let (row, rec) = mine[id]!
            let theirs = rows[id]!, theirRec = to.rec(tasks, id)
            var out = theirs
            var tags = tagIds(theirs)
            var changed: Set<String> = []
            var waiting: String?
            var conflict: (title: JSON?, notes: JSON)?

            for register in registers + tagRegisters(row, theirs) where differs(register, row, theirs) {
                var take = stamp(rec, register) > stamp(theirRec, register)
                if register == "completion", (row["isCompleted"] == .bool(true)) != (theirs["isCompleted"] == .bool(true)) {
                    let done = row["isCompleted"] == .bool(true)
                    if !(done ? unticked(theirs, theirRec) : unticked(row, rec)) { take = done }
                }
                if register == "notes" {
                    let a = text(row["notes"]), b = text(theirs["notes"])
                    if a.isEmpty || b.isEmpty {
                        take = b.isEmpty
                    } else if !hadSeen(take ? rec : theirRec, take ? theirRec : rec, take ? b : a) {
                        conflict = take ? (theirs["title"], theirs["notes"] ?? .null) : (row["title"], row["notes"] ?? .null)
                    }
                }
                if !take { continue }
                if register.hasPrefix(TallyxSchema.tagPrefix) {
                    let tag = String(register.dropFirst(TallyxSchema.tagPrefix.count))
                    if !hasTag(row, register) { tags.remove(tag) } else if here[TallyxSchema.tags]!.contains(tag) { tags.insert(tag) }
                    continue
                }
                if register == "categoryId", let c = row["categoryId"]?.stringValue, !here[TallyxSchema.categories]!.contains(c) { continue }
                if register == "parentTaskId", let parent = row["parentTaskId"]?.stringValue {
                    if isUnder(parent, id) { continue }
                    if rows[parent] == nil { waiting = parent; continue }
                }
                for m in members(register) { out[m] = row[m] ?? .null }
                changed.insert(register)
            }
            out["tagIds"] = .array(tags.sorted().map { .string($0) })

            // Re-opening the task must not give its series a second open one.
            if openRepeat(out), !openRepeat(theirs), openInSeries(out["seriesId"]?.stringValue, not: id) != nil {
                for register in ["completion", "archive"] {
                    for m in members(register) { out[m] = theirs[m] }
                    changed.remove(register)
                }
            }

            if let conflict { keepConflict(id, out, title: conflict.title, notes: conflict.notes) }
            var f: [Key: JSON] = [:]
            for register in changed { for m in members(register) { f[m] = out[m] ?? .null } }
            for register in tagRegisters(out, theirs) where differs(register, out, theirs) { f[Key(register)] = .bool(hasTag(out, register)) }
            rows[id] = out
            if !f.isEmpty { edit(id, f) }
            return waiting
        }

        var added: [String] = []
        var moves: [(id: String, parent: String)] = []
        /// Tasks of this device that the joined library has deleted, and the copy that stands for each.
        var deleted: [String: String?] = [:]
        for id in order {
            let (row, rec) = mine[id]!
            if rows[id] != nil {
                if !untouched(id, row), let parent = merge(id) { moves.append((id, parent)) }
                continue
            }
            let theirs = to.rec(tasks, id)
            // Taken back by un-ticking, not deleted by a person: it can be added again.
            let removed = theirs?.alive.map { !($0.value == .bool(false) && KeptEdits.isGenerated($0.hlc)) } ?? false
            let orphan = theirs == nil && row["parentTaskId"]?.stringValue.map { deleted[$0] != nil } == true
            if !removed && !orphan { added.append(id); continue }
            let at = theirs?.alive?.hlc ?? ""
            var was = recordValues(theirs)
            was["tagIds"] = .array(was.compactMap { k, v in
                k.value.hasPrefix(TallyxSchema.tagPrefix) && v == .bool(true) ? .string(String(k.value.dropFirst(TallyxSchema.tagPrefix.count))) : nil
            })
            let words = text(row["notes"])
            let kept = orphan || (content + tagRegisters(row, was)).contains { r in
                differs(r, row, was) && (stamp(rec, r) > at || (r == "notes" && !words.isEmpty && !hadSeen(theirs, rec, words)))
            }
            let copy = copyId(recordId: id, loserHlc: "bring-gone|\(row["title"]?.stringValue ?? "")|\(words)")
            deleted[id] = .some(kept ? copy : nil)
            if !kept { continue }
            var f = fields(row)
            f["title"] = .string((row["title"]?.stringValue ?? "") + KeptEdits.suffix)
            let parent = row["parentTaskId"]?.stringValue
            let home = parent.flatMap { rows[$0] != nil ? $0 : deleted[$0] ?? nil }
            f["parentTaskId"] = home.map { .string($0) } ?? .null
            if let c = row["categoryId"]?.stringValue, !here[TallyxSchema.categories]!.contains(c) { f["categoryId"] = .null }
            keepCopy(copy, f)
        }

        // Tasks this device deleted and the joined library has not touched since.
        var gone: Set<String> = []
        for (key, rec) in source.colls[tasks] ?? [:] {
            let id = key.value
            guard let row = rows[id], let theirs = to.rec(tasks, id), let alive = rec.alive,
                  alive.value == .bool(false), !KeptEdits.isGenerated(alive.hlc) else { continue }
            if id.hasPrefix(samplePrefix), recordValues(rec)["createdAt"] != row["createdAt"] { continue }
            let touched = (registers.filter { $0 != "sortOrder" && $0 != "parentTaskId" } + tagRegisters(row))
                .contains { stamp(theirs, $0) > alive.hlc }
            let words = text(row["notes"])
            if !touched && (words.isEmpty || words == text(recordValues(rec)["notes"])) { gone.insert(id) }
        }
        // A task with a subtask that stays has to stay too, or the subtask would be hidden with it.
        var again = true
        while again {
            again = false
            for id in gone where rows.contains(where: { $0.value["parentTaskId"]?.stringValue == id && !gone.contains($0.key) }) {
                gone.remove(id)
                again = true
            }
        }
        if !gone.isEmpty {
            ops += KeptEdits.deleting(gone.sorted().map { (TallyxSchema.tasks, Key($0)) }, in: target)
            for id in gone { rows[id] = nil }
        }

        // Where a series already has its open task there, the one from here is not added: its notes still are,
        // and so are subtasks the open one does not have.
        var standIn: [String: String] = [:]
        // The other library's own conflict copy may say what a task or a copy here already says. Only one
        // nobody has touched since it was made: a date, star or tag put on it is the person's.
        func saidAlready(_ id: String, _ row: RowJSON) -> Bool {
            let title = row["title"]?.stringValue ?? "", words = text(row["notes"])
            let base = baseTitle(title)
            let rec = mine[id]!.rec
            if rec.fields.values.contains(where: { $0.hlc != rec.alive?.hlc }) { return false }
            if base == title || words.isEmpty || mine.values.contains(where: { $0.row["parentTaskId"]?.stringValue == id }) { return false }
            return rows.values.contains {
                baseTitle($0["title"]?.stringValue ?? "") == base && text($0["notes"]) == words
                    && ($0["isCompleted"] == .bool(true) || row["isCompleted"] != .bool(true))
            }
        }
        for id in added {
            var (row, rec) = mine[id]!
            if saidAlready(id, row) { continue }
            let parent = row["parentTaskId"]?.stringValue.flatMap { standIn[$0] }
            let other: String?
            if let parent {
                other = rows.filter { $0.value["parentTaskId"]?.stringValue == parent && $0.value["title"] == row["title"] }.keys.sorted().first
            } else {
                other = openRepeat(row) ? openInSeries(row["seriesId"]?.stringValue, not: id) : nil
            }
            if let other, var onto = rows[other] {
                standIn[id] = other
                let words = text(row["notes"]), have = text(onto["notes"])
                if words.isEmpty || words == have { continue }
                if have.isEmpty {
                    onto["notes"] = row["notes"]
                    rows[other] = onto
                    edit(other, ["notes": row["notes"] ?? .null])
                } else if !hadSeen(to.rec(tasks, other), rec, words) {
                    keepConflict(other, onto, title: row["title"], notes: row["notes"] ?? .null)
                }
                continue
            }
            if let parent { row["parentTaskId"] = .string(parent) }
            var f = recordValues(rec)
            f[TallyxSchema.asOf] = f["updatedAt"]
            if let p = row["parentTaskId"]?.stringValue { f["parentTaskId"] = .string(p) }
            // A record taken back by un-ticking keeps its old tags: clear the ones this task does not have.
            for name in (to.rec(tasks, id)?.fields ?? [:]).keys where name.value.hasPrefix(TallyxSchema.tagPrefix) && f[name] == nil {
                f[name] = .bool(false)
            }
            ops.append(.create(coll: tasks, id: Key(id), fields: f))
            rows[id] = row
        }
        // Checked again here: the new parent and the other moves were not there when the move was noted.
        for move in moves where rows[move.parent] != nil && !isUnder(move.parent, move.id) {
            edit(move.id, ["parentTaskId": .string(move.parent)])
            rows[move.id]?["parentTaskId"] = .string(move.parent)
        }
        return ops
    }
}

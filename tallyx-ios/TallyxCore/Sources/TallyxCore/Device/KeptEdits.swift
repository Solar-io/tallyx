import Foundation
import DevsyncCore

/// The web's src/lib/devsync/keptEdits.ts: a delete still wins on its own record, but what the deleting
/// device had not seen is not thrown away. It becomes a new record marked "(deleted, edit kept)".
///
/// A delete writes `dx` on the record: the newest write of each device it had seen. A content register
/// newer than that was not seen. A delete made by an older app has no `dx`; only a write later than the
/// delete itself is then known to be unseen. A register stamped like `createdAt` is part of creating the
/// record, not an edit of it. A subtask alive under a deleted task is hidden with it, so it is copied out.
///
/// A copy notes in `kc` what it was made from. A later copy of the same record that holds everything an
/// earlier one did takes its place, and the earlier one is deleted unless the user changed it. A copy
/// already covered by another, even a deleted one, is not made.
///
/// The register shape, the rule and the copy's id must match the web's.
public enum KeptEdits {
    public static let suffix = " (deleted, edit kept)"
    static let seenRegister = Key("dx")
    /// On a copy: the record it was made from, and how much of it (`Origin`).
    static let originRegister = Key("kc")
    private static let zero = "0000000000000000-"
    private static let maxChain = 10_000

    private static var content: [Key: Set<String>] {
        [TallyxSchema.tasks: ["title", "notes", "categoryId", "priority", "difficulty", "duration", "isImportant", "reminderAt", "due", "series"],
         TallyxSchema.categories: ["name", "color", "icon"],
         TallyxSchema.tags: ["name", "color"]]
    }

    /// The `.delete` ops plus, for each, the `dx` edit saying what had been seen of the records deleted together.
    public static func deleting(_ keys: [(coll: Key, id: Key)], in state: State) -> [Op] {
        var seen: [String: String] = [:]
        func see(_ h: String) {
            let d = hlcDevice(h)
            if !h.hasPrefix(zero), (seen[d] ?? "") < h { seen[d] = h }
        }
        for k in keys {
            guard let rec = state.colls[k.coll]?[k.id] else { continue }
            if let a = rec.alive { see(a.hlc) }
            for (name, reg) in rec.fields where name != seenRegister { see(reg.hlc) }
        }
        let value = JSON.object(Dictionary(uniqueKeysWithValues: seen.map { (Key($0.key), JSON.string($0.value)) }))
        return keys.map { .delete(coll: $0.coll, id: $0.id) }
            + keys.map { .edit(coll: $0.coll, id: $0.id, fields: [seenRegister: value]) }
    }

    /// Whether the delete of `gone` was made without having seen the write stamped `hlc`.
    private static func unseen(_ gone: RecordState, _ hlc: String) -> Bool {
        guard let deleted = gone.alive?.hlc else { return false }
        let by = hlcDevice(deleted)
        if hlc.hasPrefix(zero) || hlcDevice(hlc) == by { return false }
        if let marker = gone.fields[seenRegister], hlcDevice(marker.hlc) == by, marker.hlc > deleted {
            return hlc > (marker.value.objectValue?[Key(hlcDevice(hlc))]?.stringValue ?? "")
        }
        return hlc > deleted
    }

    private static func isDeleted(_ rec: RecordState?) -> Bool { rec?.alive?.value.boolValue == false }

    private static func isContent(_ coll: Key, _ name: Key) -> Bool {
        content[coll]?.contains(name.value) == true || (coll == TallyxSchema.tasks && name.value.hasPrefix("tag."))
    }

    private static func contentStamps(_ coll: Key, _ rec: RecordState) -> [String: String] {
        Dictionary(uniqueKeysWithValues: rec.fields.filter { isContent(coll, $0.key) }.map { ($0.key.value, $0.value.hlc) })
    }

    /// The writes to a deleted record that its delete had not seen, oldest first.
    private static func unseenEdits(_ coll: Key, _ rec: RecordState) -> [String] {
        let born = rec.fields["createdAt"]?.hlc
        var out: Set<String> = []
        for (name, reg) in rec.fields {
            if isContent(coll, name), reg.hlc != born, unseen(rec, reg.hlc) { out.insert(reg.hlc) }
        }
        return out.sorted()
    }

    private static func parentId(_ rec: RecordState?) -> Key? {
        guard let p = rec?.fields["parentTaskId"]?.value.stringValue, !p.isEmpty else { return nil }
        return Key(p)
    }

    /// `v`: the stamp of each content field the copy was made from. A copy of a text written apart has
    /// `f` and `h` instead: the field, and the stamp of the version it holds.
    private struct Origin {
        let o: Key
        var v: [String: String]? = nil
        var f: String? = nil
        var h: String? = nil

        var json: JSON {
            var out: [Key: JSON] = ["o": .string(o.value)]
            if let v { out["v"] = .object(Dictionary(uniqueKeysWithValues: v.map { (Key($0.key), JSON.string($0.value)) })) }
            if let f { out["f"] = .string(f) }
            if let h { out["h"] = .string(h) }
            return .object(out)
        }
    }

    private static func origin(_ rec: RecordState?) -> Origin? {
        guard let value = rec?.fields[originRegister]?.value.objectValue, let o = value["o"]?.stringValue else { return nil }
        let v = value["v"]?.objectValue.map { object in
            Dictionary(uniqueKeysWithValues: object.map { ($0.key.value, $0.value.stringValue ?? "") })
        }
        return Origin(o: Key(o), v: v, f: value["f"]?.stringValue, h: value["h"]?.stringValue)
    }

    private static func copies(of id: Key, in records: [Key: RecordState]) -> [(id: Key, rec: RecordState, origin: Origin)] {
        records.compactMap { key, rec in
            guard let o = origin(rec), o.o == id else { return nil }
            return (key, rec, o)
        }
    }

    /// Whether a copy made from `a` holds everything one made from `b` does.
    private static func covers(_ a: [String: String], _ b: [String: String]) -> Bool {
        b.allSatisfy { (a[$0.key] ?? "") >= $0.value }
    }

    /// Whether another copy of the same record takes the place of copy `id`. Of two equal ones the lower id stays.
    private static func replaced(_ records: [Key: RecordState], _ id: Key) -> Bool {
        guard let mine = origin(records[id]) else { return false }
        if let f = mine.f, let h = mine.h {
            // A text kept apart is out of date once the device that wrote it has rewritten it.
            let register = Key((f == "title" ? "tv." : "nv.") + hlcDevice(h))
            return records[mine.o]?.fields[register].map { $0.hlc > h } ?? false
        }
        guard let v = mine.v else { return false }
        return copies(of: mine.o, in: records).contains { other in
            guard other.id != id, let o = other.origin.v, covers(o, v) else { return false }
            return !covers(v, o) || other.id.value < id.value
        }
    }

    /// The copy of record `id` to put other things under, if it has one that is showing.
    private static func currentCopy(_ records: [Key: RecordState], of id: Key) -> Key? {
        copies(of: id, in: records)
            .filter { $0.origin.v != nil && isVisible($0.rec) && !replaced(records, $0.id) }
            .map(\.id).min { $0.value < $1.value }
    }

    /// Where a copy of something that was under `parent` belongs.
    private static func home(_ tasks: [Key: RecordState], _ parent: Key?) -> Key? {
        guard let parent else { return nil }
        return isVisible(tasks[parent]) ? parent : currentCopy(tasks, of: parent)
    }

    /// Whether nothing but its place has been written on a copy since it was made.
    private static func untouched(_ rec: RecordState) -> Bool {
        guard let made = rec.alive?.hlc else { return false }
        return rec.fields.allSatisfy { $0.key == "parentTaskId" || $0.value.hlc <= made }
    }

    /// The nearest deleted task above `rec`, when `rec` was put under it without the delete knowing.
    private static func orphaned(_ tasks: [Key: RecordState], _ rec: RecordState) -> RecordState? {
        var link = parentId(rec)
        var seen: Set<Key> = []
        while let id = link, !seen.contains(id), seen.count < maxChain {
            seen.insert(id)
            let parent = tasks[id]
            if let parent, isDeleted(parent) {
                // A copy under a replaced copy is moved (`tidy`), not copied again.
                if origin(rec) != nil, replaced(tasks, id) { return nil }
                return unseen(parent, rec.fields["parentTaskId"]!.hlc) ? parent : nil
            }
            link = parentId(parent)
        }
        return nil
    }

    /// The writes `state` calls for: the copies it does not hold (a deleted copy is held), the deletes
    /// of copies that others replace, and the moves of copies to where they now belong.
    public static func missingCopies(_ state: State) -> [Op] {
        var ops: [Op] = []

        for coll in [TallyxSchema.tasks, TallyxSchema.categories, TallyxSchema.tags] {
            // The records, with the copies made below added as they are made.
            var records = state.colls[coll] ?? [:]

            func depth(_ id: Key) -> Int {
                var n = 0
                var cur = parentId(records[id])
                while let p = cur, n < 100 { n += 1; cur = parentId(records[p]) }
                return n
            }

            var ids = records.keys.sorted { $0.value < $1.value }
            // Parents first, so that a subtask's copy can sit under its parent's copy.
            if coll == TallyxSchema.tasks { ids.sort { (depth($0), $0.value) < (depth($1), $1.value) } }
            for id in ids {
                guard let rec = records[id] else { continue }
                var writes: [String] = []
                var seed = ""
                if isDeleted(rec) {
                    writes = unseenEdits(coll, rec)
                    seed = "gone|" + writes.joined(separator: ",")
                } else if coll == TallyxSchema.tasks, isVisible(rec), orphaned(records, rec) != nil {
                    // Its content is in the id, so that a change which arrives later makes a new copy.
                    writes = Set(Array(contentStamps(coll, rec).values) + [rec.fields["parentTaskId"]!.hlc]).sorted()
                    seed = "orphan|" + writes.joined(separator: ",")
                }
                if writes.isEmpty { continue }

                // Texts written apart from each other are each kept, as for a task that still exists.
                var texts: [(seed: String, values: [String: JSON], origin: Origin)] =
                    [(seed, [:], Origin(o: id, v: contentStamps(coll, rec)))]
                if coll == TallyxSchema.tasks, isDeleted(rec) {
                    for (field, prefix) in KeepBoth.fields {
                        for v in KeepBoth.lost(rec, field: field, prefix: prefix) where unseen(rec, v.hlc) {
                            texts.append(("gone|\(field)|\(v.hlc)", [field: v.value], Origin(o: id, f: field, h: v.hlc)))
                        }
                    }
                }

                for t in texts {
                    let copy = Key(copyId(recordId: id.value, loserHlc: t.seed))
                    if records[copy] != nil { continue }
                    // Made from older news than a copy that exists, shown or deleted.
                    if let v = t.origin.v, copies(of: id, in: records).contains(where: { $0.origin.v.map { covers($0, v) } == true }) { continue }
                    var f = recordValues(rec).filter {
                        $0.key != seenRegister && $0.key != originRegister
                            && !$0.key.value.hasPrefix("tv.") && !$0.key.value.hasPrefix("nv.")
                            && !["recurrence", "seriesId", "seriesEndedAt"].contains($0.key.value)
                    }
                    for (name, value) in t.values { f[Key(name)] = value }
                    let name: Key = coll == TallyxSchema.tasks ? "title" : "name"
                    let text = f[name]?.stringValue ?? ""
                    f[name] = .string(text.hasSuffix(suffix) ? text : text + suffix)
                    f[originRegister] = t.origin.json
                    // Every field of a create shares one stamp; with `createdAt` among them none counts as an edit.
                    f["createdAt"] = f["createdAt"] ?? .null
                    if coll == TallyxSchema.tasks, let parent = parentId(rec), !isVisible(records[parent]) {
                        f["parentTaskId"] = home(records, parent).map { .string($0.value) } ?? .null
                    }
                    // Stands in for the write, so that what follows sees the copy.
                    let stamp = zero + "--------"
                    var made = RecordState()
                    made.alive = Reg(.bool(true), stamp)
                    made.fields = f.mapValues { Reg($0, stamp) }
                    records[copy] = made
                    ops.append(.create(coll: coll, id: copy, fields: f))
                }
            }
            ops += tidy(coll, records)
        }
        return ops
    }

    /// Delete the untouched copies that others replace, and move copies to where they now belong.
    private static func tidy(_ coll: Key, _ all: [Key: RecordState]) -> [Op] {
        var records = all
        var ops: [Op] = []
        let ids = records.keys.filter { origin(records[$0]) != nil }.sorted { $0.value < $1.value }
        func inUse(_ copy: Key) -> Bool {
            coll == TallyxSchema.tasks && records.values.contains { isVisible($0) && origin($0) == nil && parentId($0) == copy }
        }
        for id in ids {
            guard let rec = records[id], isVisible(rec), untouched(rec), replaced(records, id), !inUse(id) else { continue }
            // An empty `dx`: whatever is written on the copy besides its making was not seen by this delete.
            ops.append(.delete(coll: coll, id: id))
            ops.append(.edit(coll: coll, id: id, fields: [seenRegister: .object([:])]))
            records[id]?.alive?.value = .bool(false)
        }
        guard coll == TallyxSchema.tasks else { return ops }
        for id in ids {
            guard let rec = records[id], isVisible(rec), let link = rec.fields["parentTaskId"],
                  let made = rec.alive?.hlc, let o = origin(rec), let source = records[o.o] else { continue }
            let was = parentId(source)
            let want = home(records, was)
            let now = parentId(rec)
            if now == want { continue }
            // Only from where a copy was put: never from where the user moved it.
            let asMade = link.hlc <= made && (now == nil || now == was)
            let underReplaced = now.map { origin(records[$0])?.o == was && replaced(records, $0) } ?? false
            if asMade || underReplaced {
                ops.append(.edit(coll: coll, id: id, fields: ["parentTaskId": want.map { .string($0.value) } ?? .null]))
            }
        }
        return ops
    }
}

import Foundation
@_exported import DevsyncCore

/// The Tallyx wire schema, exactly as the web has it (src/lib/devsync/schema.ts): one constant, no
/// `fork` and no `editRevives`, so existence is delete-wins. A register is one last-writer-wins field;
/// a group is several fields that always travel together.
public enum TallyxSchema {
    public static let tasks: Key = "tasks"
    public static let categories: Key = "categories"
    public static let tags: Key = "tags"
    public static let library: Key = "library"
    /// One record per device, by its devsync device id: the name shown in the device list.
    public static let devices: Key = "devices"
    public static let tagPrefix = "tag."

    public static let schema = Schema(collections: [
        tasks: CollSchema(groups: [
            "completion": ["isCompleted", "completedAt"],
            "archive": ["isArchived", "archivedAt"],
            "due": ["dueDate", "dueTime"],
            "series": ["recurrence", "seriesId", "seriesEndedAt"],
        ]),
        categories: CollSchema(),
        tags: CollSchema(),
        library: CollSchema(),
        devices: CollSchema(),
    ])

    public static func tagRegister(_ tagId: String) -> Key { Key(tagPrefix + tagId) }

    /// The `updatedAt` a task record was created with, where that is not the time of creating it (a restore):
    /// how old its values are, however the task is edited later. The web's src/lib/devsync/asOf.ts.
    public static let asOf: Key = "asOf"
}

/// A row as JSON: the shape the web's `registersToRow` + `normalize` produce, minus `rev` and `userId`.
public typealias RowJSON = [Key: JSON]

/// Plain values of a record with groups expanded (the web's `recordValues`).
public func recordValues(_ rec: RecordState?) -> [Key: JSON] {
    guard let rec else { return [:] }
    let groups = TallyxSchema.schema.collections[TallyxSchema.tasks]!.groups
    var out: [Key: JSON] = [:]
    var names = Set(rec.fields.keys)
    names.formUnion(rec.heads.keys)
    for r in names {
        let v = registerValue(rec, r) ?? .null
        if groups[r] != nil, let obj = v.objectValue {
            for (k, x) in obj { out[k] = x }
        } else {
            out[r] = v
        }
    }
    return out
}

/// Reads records of a state for normalisation.
public struct StateReader {
    public let state: State
    public init(_ state: State) { self.state = state }
    public func rec(_ coll: Key, _ id: String) -> RecordState? { state.colls[coll]?[Key(id)] }
    public func visible(_ coll: Key, _ id: String) -> Bool { isVisible(rec(coll, id)) }
}

private let maxChain = 10_000
private func str(_ j: JSON?) -> String? { j?.stringValue }
private func nullable(_ s: String?) -> JSON { s.map { .string($0) } ?? .null }
private func nul(_ j: JSON?) -> JSON { j ?? .null }
private func num(_ j: JSON?) -> JSON? { if case .number(let n)? = j { return .number(n) }; return nil }

public enum TaskRegisters {
    /// ISO-8601 with milliseconds, as JS `toISOString()` prints it.
    public static func iso(_ date: Date) -> String {
        isoFormatter.string(from: date)
    }
    private static let isoFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    /// The visible ancestors of a category from the topmost visible one down. A category whose parent is
    /// not visible has none (it sits at the root); one in a parent cycle also has none (spec 5.5).
    public static func categoryChain(_ id: String, _ reader: StateReader) -> [String] {
        var chain: [String] = []
        var seen: Set<String> = [id]
        var cur = str(recordValues(reader.rec(TallyxSchema.categories, id))["parentId"])
        var i = 0
        while let c = cur, !c.isEmpty, i < maxChain {
            i += 1
            if seen.contains(c) { return [] }
            if !reader.visible(TallyxSchema.categories, c) { break }
            seen.insert(c)
            chain.insert(c, at: 0)
            cur = str(recordValues(reader.rec(TallyxSchema.categories, c))["parentId"])
        }
        return chain
    }

    /// All ancestors of a task are visible and the chain has no cycle.
    public static func ancestryVisible(_ id: String, _ reader: StateReader) -> Bool {
        var seen: Set<String> = [id]
        var cur = str(recordValues(reader.rec(TallyxSchema.tasks, id))["parentTaskId"])
        var i = 0
        while let c = cur, !c.isEmpty, i < maxChain {
            i += 1
            if seen.contains(c) { return false }
            seen.insert(c)
            let parent = reader.rec(TallyxSchema.tasks, c)
            if !isVisible(parent) { return false }
            cur = str(recordValues(parent)["parentTaskId"])
        }
        return true
    }

    /// The web's `registersToRow` for one collection, with its defaults, then `normalize` (a category that
    /// is not visible clears `categoryId`; a tag that is not visible leaves `tagIds`). nil when the record
    /// is not materialised at all (not visible, or a task with a hidden ancestor).
    public static func row(coll: Key, id: String, reader: StateReader) -> RowJSON? {
        let rec = reader.rec(coll, id)
        guard isVisible(rec) else { return nil }
        let v = recordValues(rec)
        let fallback = iso(Date(timeIntervalSince1970: TimeInterval(hlcPhysical(rec?.alive?.hlc ?? "0")) / 1000))

        if coll == TallyxSchema.tasks {
            guard ancestryVisible(id, reader) else { return nil }
            let createdAt = str(v["createdAt"]) ?? fallback
            var cat = str(v["categoryId"])
            if let c = cat, !reader.visible(TallyxSchema.categories, c) { cat = nil }
            let tagIds = v.compactMap { (k, x) -> String? in
                k.value.hasPrefix(TallyxSchema.tagPrefix) && x == .bool(true) ? String(k.value.dropFirst(TallyxSchema.tagPrefix.count)) : nil
            }.sorted().filter { reader.visible(TallyxSchema.tags, $0) }
            return [
                "id": .string(id),
                "title": .string(str(v["title"]) ?? ""),
                "notes": nul(v["notes"]),
                "categoryId": nullable(cat),
                "parentTaskId": nullable(str(v["parentTaskId"])),
                "dueDate": nullable(str(v["dueDate"])), "dueTime": nullable(str(v["dueTime"])),
                "reminderAt": nullable(str(v["reminderAt"])), "duration": num(v["duration"]) ?? .null,
                "priority": .string(str(v["priority"]) ?? "none"), "difficulty": nullable(str(v["difficulty"])),
                "isImportant": .bool(v["isImportant"] == .bool(true)),
                "isCompleted": .bool(v["isCompleted"] == .bool(true)), "completedAt": nullable(str(v["completedAt"])),
                "isArchived": .bool(v["isArchived"] == .bool(true)), "archivedAt": nullable(str(v["archivedAt"])),
                "recurrence": nul(v["recurrence"]), "seriesId": nullable(str(v["seriesId"])),
                "seriesEndedAt": nullable(str(v["seriesEndedAt"])),
                "sortOrder": num(v["sortOrder"]) ?? .number(0),
                "subtaskSettings": nul(v["subtaskSettings"]),
                "createdAt": .string(createdAt), "updatedAt": .string(str(v["updatedAt"]) ?? createdAt),
                "tagIds": .array(tagIds.map { .string($0) }),
            ]
        }
        if coll == TallyxSchema.categories {
            let chain = categoryChain(id, reader)
            let createdAt = str(v["createdAt"]) ?? fallback
            return [
                "id": .string(id),
                "parentId": nullable(chain.last),
                "name": .string(str(v["name"]) ?? ""),
                "color": .string(str(v["color"]) ?? "#4a7fb5"),
                "icon": nullable(str(v["icon"])),
                "sortOrder": num(v["sortOrder"]) ?? .number(0),
                "depth": .number(Double(chain.count)),
                "path": .string(chain.map { "/" + $0 }.joined()),
                "createdAt": .string(createdAt), "updatedAt": .string(str(v["updatedAt"]) ?? createdAt),
            ]
        }
        if coll == TallyxSchema.tags {
            return [
                "id": .string(id),
                "name": .string(str(v["name"]) ?? ""),
                "color": .string(str(v["color"]) ?? "#10b981"),
                "createdAt": .string(str(v["createdAt"]) ?? fallback),
            ]
        }
        return nil
    }

    /// Every materialised row of a state, by collection and id: the pure projection the entity tables
    /// must always equal.
    public static func project(_ state: State) -> [Key: [String: RowJSON]] {
        let reader = StateReader(state)
        var out: [Key: [String: RowJSON]] = [:]
        for coll in [TallyxSchema.tasks, TallyxSchema.categories, TallyxSchema.tags] {
            for id in (state.colls[coll] ?? [:]).keys {
                if let r = row(coll: coll, id: id.value, reader: reader) { out[coll, default: [:]][id.value] = r }
            }
        }
        return out
    }

    /// The records that must be materialised again because a record they depend on changed: visibility of
    /// a category, tag or task; any category (depth and path follow the parent chain). `wasVisible` is each
    /// changed record's visibility before the commit, keyed `coll\0id`.
    public static func expandDependents(_ state: State, keys: [(coll: Key, id: Key)], wasVisible: [String: Bool]) -> [(coll: Key, id: Key)] {
        let reader = StateReader(state)
        var out: [String: (coll: Key, id: Key)] = [:]
        func add(_ c: Key, _ i: Key) { out[c.value + "\u{0}" + i.value] = (c, i) }
        for k in keys { add(k.coll, k.id) }

        var changedCats = Set<String>(), changedTags = Set<String>(), changedTasks = Set<String>()
        var anyCategory = false
        for k in keys {
            if k.coll == TallyxSchema.categories { anyCategory = true }
            let before = wasVisible[k.coll.value + "\u{0}" + k.id.value] ?? false
            let after = reader.visible(k.coll, k.id.value)
            if before == after { continue }
            if k.coll == TallyxSchema.categories { changedCats.insert(k.id.value) }
            else if k.coll == TallyxSchema.tags { changedTags.insert(k.id.value) }
            else if k.coll == TallyxSchema.tasks { changedTasks.insert(k.id.value) }
        }
        if anyCategory { for id in (state.colls[TallyxSchema.categories] ?? [:]).keys { add(TallyxSchema.categories, id) } }

        if !changedCats.isEmpty || !changedTags.isEmpty || !changedTasks.isEmpty {
            var byParent: [String: [String]] = [:]
            for (id, rec) in state.colls[TallyxSchema.tasks] ?? [:] {
                let v = recordValues(rec)
                if let c = str(v["categoryId"]), changedCats.contains(c) { add(TallyxSchema.tasks, id) }
                for t in changedTags where v[TallyxSchema.tagRegister(t)] != nil { add(TallyxSchema.tasks, id) }
                if let p = str(v["parentTaskId"]), !p.isEmpty { byParent[p, default: []].append(id.value) }
            }
            var stack = Array(changedTasks)
            var seen = Set(stack)
            while let top = stack.popLast() {
                for c in byParent[top] ?? [] where !seen.contains(c) {
                    seen.insert(c)
                    add(TallyxSchema.tasks, Key(c))
                    stack.append(c)
                }
            }
        }
        return Array(out.values)
    }
}

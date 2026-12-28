import Foundation
import SwiftData

/// The device library's devsync store (D_DESIGN 4.3). `commit` upserts the meta row and the record
/// rows in the delta, materialises those records and their dependents into the three entity tables,
/// then calls ONE `save()`. On any throw it rolls the context back, so the records, the projection and
/// the cursor/outbox move together or not at all.
@MainActor
public final class SwiftDataDevsyncStore: DevsyncStore {
    private let context: ModelContext
    private let calendar: Calendar

    /// Tests: runs after everything is staged and before `save()`; a throw must leave nothing behind.
    public var beforeSave: (() throws -> Void)?

    public init(context: ModelContext, calendar: Calendar = .current) {
        self.context = context
        self.calendar = calendar
    }

    // MARK: load

    public func load() async throws -> Persisted? {
        let metaRows = try context.fetch(FetchDescriptor<DSMetaEntity>())
        let records = try context.fetch(FetchDescriptor<DSRecordEntity>())
        guard let meta = metaRows.first else {
            precondition(records.isEmpty, "DSRecordEntity rows without a DSMetaEntity row")
            return nil
        }
        var p = try Self.decodeMeta(meta.json)
        var colls: [String: [String: JSON]] = [:]
        for r in records { colls[r.coll, default: [:]][r.id] = try JSON.parse(r.json) }
        let revived = reviveState(.object(["colls": .object(colls.reduce(into: [Key: JSON]()) { acc, c in
            acc[Key(c.key)] = .object(c.value.reduce(into: [Key: JSON]()) { $0[Key($1.key)] = $1.value })
        })]))
        p.state = revived
        try fillRecurrence(from: revived)
        return p
    }

    /// `TaskEntity.recurrence` is newer than some libraries. SwiftData adds it empty, and an entity is otherwise
    /// only rewritten when its record changes, so a task that repeats would not say so until then.
    private func fillRecurrence(from state: State) throws {
        var rules: [String: String] = [:]
        for (id, rec) in state.colls[TallyxSchema.tasks] ?? [:] {
            if let text = recurrenceText(recordValues(rec)["recurrence"]) { rules[id.value] = text }
        }
        let wanted = Array(rules.keys)
        guard !wanted.isEmpty else { return }
        let empty = try context.fetch(FetchDescriptor<TaskEntity>(predicate: #Predicate { $0.recurrence == nil && wanted.contains($0.id) }))
        guard !empty.isEmpty else { return }
        for t in empty { t.recurrence = rules[t.id] }
        try context.save()
    }

    // MARK: commit

    public func commit(_ p: Persisted, delta: Delta) async throws {
        do {
            try stage(p, delta)
            try beforeSave?()
            try context.save()
        } catch {
            context.rollback()
            throw error
        }
    }

    private func stage(_ p: Persisted, _ delta: Delta) throws {
        // Meta row
        let metaJSON = Self.encodeMeta(p)
        if let meta = try context.fetch(FetchDescriptor<DSMetaEntity>()).first {
            if meta.json != metaJSON { meta.json = metaJSON }
        } else {
            context.insert(DSMetaEntity(json: metaJSON))
        }

        // Record rows: upsert, remembering each record's visibility before this commit.
        let keys = delta.records.map { DSRecordEntity.key(coll: $0.coll.value, id: $0.id.value) }
        var existing: [String: DSRecordEntity] = [:]
        if !keys.isEmpty {
            let wanted = keys
            for r in try context.fetch(FetchDescriptor<DSRecordEntity>(predicate: #Predicate { wanted.contains($0.key) })) {
                existing[r.key] = r
            }
        }
        var wasVisible: [String: Bool] = [:]
        for (coll, id) in delta.records {
            let key = DSRecordEntity.key(coll: coll.value, id: id.value)
            let old = existing[key]
            wasVisible[coll.value + "\u{0}" + id.value] = old.map { Self.isVisible(json: $0.json, coll: coll, id: id) } ?? false
            guard let rec = p.state.colls[coll]?[id] else { continue }
            let json = Self.recordJSON(rec, coll: coll, id: id)
            if let old { if old.json != json { old.json = json } }
            else { context.insert(DSRecordEntity(coll: coll.value, id: id.value, json: json)) }
        }

        // Materialise the delta and everything that depends on it.
        let work = TaskRegisters.expandDependents(p.state, keys: delta.records, wasVisible: wasVisible)
        try Materializer(context: context, calendar: calendar).materialise(state: p.state, keys: work)
    }

    // MARK: wipe

    /// Remove every record, the meta row and every entity. The device library is empty afterwards.
    public func wipe() throws {
        do {
            for r in try context.fetch(FetchDescriptor<DSRecordEntity>()) { context.delete(r) }
            for m in try context.fetch(FetchDescriptor<DSMetaEntity>()) { context.delete(m) }
            for t in try context.fetch(FetchDescriptor<TaskEntity>()) { context.delete(t) }
            for c in try context.fetch(FetchDescriptor<CategoryEntity>()) { context.delete(c) }
            for t in try context.fetch(FetchDescriptor<TagEntity>()) { context.delete(t) }
            try context.save()
        } catch {
            context.rollback()
            throw error
        }
    }

    // MARK: codecs

    /// The canonical JSON of one record: the value `State.json` holds for it.
    static func recordJSON(_ rec: RecordState, coll: Key, id: Key) -> String {
        var s = State()
        s.colls[coll] = [id: rec]
        let rj = s.json["colls"]?[coll]?[id] ?? .null
        return canonicalJson(rj)
    }

    static func isVisible(json: String, coll: Key, id: Key) -> Bool {
        guard let j = try? JSON.parse(json) else { return false }
        let s = reviveState(.object(["colls": .object([coll: .object([id: j])])]))
        return DevsyncCore.isVisible(s.colls[coll]?[id])
    }

    static func encodeMeta(_ p: Persisted) -> String {
        var transports: [Key: JSON] = [:]
        for (id, t) in p.transports {
            transports[Key(id)] = t.json
        }
        let envelopes: [JSON] = p.outboxEnvelopes.map {
            .object(["dseq": .number(Double($0.dseq)), "body": .string($0.body),
                     "pending": .array($0.pending.sorted().map { .string($0) })])
        }
        return canonicalJson(.object([
            "v": .number(2),
            "device": .string(p.device),
            "hlc": .object(["l": .number(Double(p.hlc.l)), "c": .number(Double(p.hlc.c))]),
            "dseq": .number(Double(p.dseq)),
            "vvSelf": .number(Double(p.vvSelf)),
            "outboxChanges": .array(p.outboxChanges.map { $0.json }),
            "outboxEnvelopes": .array(envelopes),
            "transports": .object(transports),
            "retiring": .array(p.retiring.map { r in
                var o: [Key: JSON] = ["transport": .string(r.transport), "mailboxId": .string(r.mailboxId), "authKey": .string(r.authKey)]
                if let e = r.endpoint { o["endpoint"] = .string(e) }
                return .object(o)
            }),
        ]))
    }

    static func decodeMeta(_ text: String) throws -> Persisted {
        let j = try JSON.parse(text)
        guard let device = j["device"]?.stringValue, let l = j["hlc"]?["l"]?.safeInt, let c = j["hlc"]?["c"]?.safeInt,
              let dseq = j["dseq"]?.safeInt, let vv = j["vvSelf"]?.safeInt else { throw DeviceStoreError.badMeta }
        var p = Persisted(device: device, hlc: Clock(l: l, c: c), dseq: dseq, vvSelf: vv)
        for raw in j["outboxChanges"]?.arrayValue ?? [] {
            guard let ch = validateChange(raw) else { throw DeviceStoreError.badMeta }
            p.outboxChanges.append(ch)
        }
        for e in j["outboxEnvelopes"]?.arrayValue ?? [] {
            guard let d = e["dseq"]?.safeInt, let b = e["body"]?.stringValue else { throw DeviceStoreError.badMeta }
            p.outboxEnvelopes.append(PendingEnvelope(dseq: d, body: b, pending: Set((e["pending"]?.arrayValue ?? []).compactMap { $0.stringValue })))
        }
        for (id, t) in j["transports"]?.objectValue ?? [:] {
            p.transports[id.value] = TransportState(json: t)
        }
        // Rotation (spec 3.2): a store written before D3 has no list.
        for r in j["retiring"]?.arrayValue ?? [] {
            guard let t = r["transport"]?.stringValue, let m = r["mailboxId"]?.stringValue, let a = r["authKey"]?.stringValue else { throw DeviceStoreError.badMeta }
            p.retiring.append(RetiringMailbox(transport: t, mailboxId: m, authKey: a, endpoint: r["endpoint"]?.stringValue))
        }
        return p
    }
}

public enum DeviceStoreError: Error, Equatable {
    case badMeta
}

// Records, changes and merge (spec section 5). Merge is a join: the result depends only on the set of changes.
// Port of ts/src/merge.ts.
import CryptoKit
import Foundation

public typealias Hlc = String
public typealias VV = [Key: Int]

/// An LWW register entry `[value, hlc]`. `alive` is a Reg whose value is a bool.
public struct Reg: Equatable, Sendable {
    public var value: JSON
    public var hlc: Hlc
    public init(_ value: JSON, _ hlc: Hlc) { self.value = value; self.hlc = hlc }
    var json: JSON { .array([value, .string(hlc)]) }
}

public struct Head: Equatable, Sendable {
    public var value: JSON
    public var hlc: Hlc
    public var vv: VV
    public init(_ value: JSON, _ hlc: Hlc, _ vv: VV) { self.value = value; self.hlc = hlc; self.vv = vv }
    var json: JSON { .array([value, .string(hlc), vvJSON(vv)]) }
}

public struct Change: Equatable, Sendable {
    public var coll: Key
    public var id: Key
    public var alive: Reg?
    public var fields: [Key: Reg]
    public var vv: VV?
    public init(coll: Key, id: Key, alive: Reg? = nil, fields: [Key: Reg] = [:], vv: VV? = nil) {
        self.coll = coll; self.id = id; self.alive = alive; self.fields = fields; self.vv = vv
    }

    public var json: JSON {
        var o: [Key: JSON] = ["coll": .string(coll.value), "id": .string(id.value)]
        if let a = alive { o["alive"] = a.json }
        o["fields"] = .object(fields.mapValues { $0.json })
        if let vv = vv { o["vv"] = vvJSON(vv) }
        return .object(o)
    }
}

public struct RecordState: Equatable, Sendable {
    public var alive: Reg?
    public var fields: [Key: Reg] = [:]
    public var heads: [Key: [Head]] = [:]
    public init() {}

    var json: JSON {
        var o: [Key: JSON] = [:]
        if let a = alive { o["alive"] = a.json }
        o["fields"] = .object(fields.mapValues { $0.json })
        let hs = heads.filter { !$0.value.isEmpty }
        if !hs.isEmpty { o["heads"] = .object(hs.mapValues { .array($0.map { $0.json }) }) }
        return .object(o)
    }
}

public struct State: Equatable, Sendable {
    public var colls: [Key: [Key: RecordState]] = [:]
    public init() {}

    /// The section 5.6 value; `canonicalState` serialises it.
    public var json: JSON {
        var cs: [Key: JSON] = [:]
        for (c, recs) in colls where !recs.isEmpty { cs[c] = .object(recs.mapValues { $0.json }) }
        return .object(["v": .number(1), "colls": .object(cs)])
    }
}

public struct CollSchema: Equatable, Sendable {
    public var fork: [Key] = []
    public var editRevives = false
    public var titleField: Key?
    public var groups: [Key: [Key]] = [:]
    public init(fork: [Key] = [], editRevives: Bool = false, titleField: Key? = nil, groups: [Key: [Key]] = [:]) {
        self.fork = fork; self.editRevives = editRevives; self.titleField = titleField; self.groups = groups
    }
}

public struct Schema: Equatable, Sendable {
    public var collections: [Key: CollSchema] = [:]
    public init(collections: [Key: CollSchema] = [:]) { self.collections = collections }

    /// Parse `{ collections: { <coll>: { fork?, editRevives?, titleField?, groups? } } }`.
    public init(json: JSON) {
        if let cs = json["collections"]?.objectValue {
            for (name, v) in cs {
                var c = CollSchema()
                c.fork = (v["fork"]?.arrayValue ?? []).compactMap { $0.stringValue.map { Key($0) } }
                c.editRevives = v["editRevives"]?.boolValue ?? false
                c.titleField = v["titleField"]?.stringValue.map { Key($0) }
                for (g, ms) in v["groups"]?.objectValue ?? [:] {
                    c.groups[g] = (ms.arrayValue ?? []).compactMap { $0.stringValue.map { Key($0) } }
                }
                collections[name] = c
            }
        }
    }
}

public func collSchema(_ schema: Schema?, _ coll: Key) -> CollSchema { schema?.collections[coll] ?? CollSchema() }

func vvJSON(_ vv: VV) -> JSON { .object(vv.reduce(into: [Key: JSON]()) { $0[$1.key] = .number(Double($1.value)) }) }

// ---- validation (section 5.2) ----
private func isNameChar(_ x: UInt8) -> Bool {
    (x >= 48 && x <= 57) || (x >= 65 && x <= 90) || (x >= 97 && x <= 122) || x == 45 || x == 95 || x == 46
}
/// ^[A-Za-z0-9_.-]{1,64}$ : collection and register names.
public func isName(_ s: String) -> Bool {
    let u = Array(s.utf8)
    return u.count >= 1 && u.count <= 64 && u.allSatisfy(isNameChar)
}

private func validVv(_ x: JSON?) -> VV? {
    guard let o = x?.objectValue else { return nil }
    var out = VV()
    for (k, v) in o {
        guard isDeviceId(k.value), let n = v.safeInt, n >= 1, n <= 9007199254740990 else { return nil }
        out[k] = n
    }
    return out
}

/// Check a wire change. Returns a normalised copy, or nil if the change must be ignored whole.
/// A present `vv` is validated even when the change writes no fork register.
public func validateChange(_ raw: JSON) -> Change? {
    guard let o = raw.objectValue else { return nil }
    guard let coll = o["coll"]?.stringValue, isName(coll) else { return nil }
    guard let id = o["id"]?.stringValue else { return nil }
    let idBytes = id.utf8.count
    if idBytes < 1 || idBytes > 256 { return nil }
    var out = Change(coll: Key(coll), id: Key(id))
    if let alive = o["alive"] {
        guard let a = alive.arrayValue, a.count == 2, let b = a[0].boolValue, let h = a[1].stringValue, isHlc(h) else { return nil }
        out.alive = Reg(.bool(b), h)
    }
    guard let fields = o["fields"]?.objectValue else { return nil }
    for (name, e) in fields {
        guard isName(name.value), let a = e.arrayValue, a.count == 2, let h = a[1].stringValue, isHlc(h) else { return nil }
        out.fields[name] = Reg(a[0], h)
    }
    if let vv = o["vv"] {
        guard let v = validVv(vv) else { return nil }
        out.vv = v
    }
    return out
}

// ---- LWW ----
private func lwwPick(_ a: Reg?, _ b: Reg) -> Reg {
    guard let a = a else { return b }
    if !exactEqual(b.hlc, a.hlc) { return utf16Less(a.hlc, b.hlc) ? b : a }
    return utf16Less(canonicalJson(a.value), canonicalJson(b.value)) ? b : a
}

// ---- version vectors ----
public func vvLeq(_ a: VV, _ b: VV) -> Bool {
    for (k, n) in a where n > (b[k] ?? 0) { return false }
    return true
}
public func vvEqual(_ a: VV, _ b: VV) -> Bool { vvLeq(a, b) && vvLeq(b, a) }
public func vvLt(_ a: VV, _ b: VV) -> Bool { vvLeq(a, b) && !vvLeq(b, a) }

// ---- fork registers ----
/// Head order: hlc descending, ties by JCS(head) descending. Negative = x sorts first.
private func headCmp(_ x: Head, _ y: Head) -> Int {
    if !exactEqual(x.hlc, y.hlc) { return utf16Less(y.hlc, x.hlc) ? -1 : 1 }
    let jx = canonicalJson(x.json)
    let jy = canonicalJson(y.json)
    return exactEqual(jx, jy) ? 0 : (utf16Less(jy, jx) ? -1 : 1)
}

private func addHead(_ heads: [Head], _ w: Head) -> [Head] {
    for x in heads where vvLt(w.vv, x.vv) { return heads }
    var next: [Head]
    if let same = heads.firstIndex(where: { vvEqual($0.vv, w.vv) }) {
        next = heads
        if headCmp(w, heads[same]) < 0 { next[same] = w }
    } else {
        next = heads.filter { !vvLt($0.vv, w.vv) }
        next.append(w)
    }
    return next.sorted { headCmp($0, $1) < 0 }
}

/// Merge one validated change into `state`.
public func mergeChange(_ state: inout State, _ ch: Change, schema: Schema? = nil) {
    if ch.alive == nil && ch.fields.isEmpty { return }  // no-op, creates no record
    let forks = collSchema(schema, ch.coll).fork
    var rec = state.colls[ch.coll]?[ch.id] ?? RecordState()
    if let a = ch.alive { rec.alive = lwwPick(rec.alive, a) }
    for (r, reg) in ch.fields {
        if forks.contains(r) {
            rec.heads[r] = addHead(rec.heads[r] ?? [], Head(reg.value, reg.hlc, ch.vv ?? [:]))
        } else {
            rec.fields[r] = lwwPick(rec.fields[r], reg)
        }
    }
    state.colls[ch.coll, default: [:]][ch.id] = rec
}

/// Merge one wire change. Returns the validated change when applied, or nil when it was malformed and ignored whole.
@discardableResult
public func mergeChange(_ state: inout State, raw: JSON, schema: Schema? = nil) -> Change? {
    guard let ch = validateChange(raw) else { return nil }
    mergeChange(&state, ch, schema: schema)
    return ch
}

public func isVisible(_ rec: RecordState?) -> Bool { rec?.alive?.value.boolValue == true }

// ---- state serialisation (section 5.6) ----
public func canonicalState(_ state: State) -> String { canonicalJson(state.json) }

/// Rebuild a State from JSON. Malformed parts are dropped.
public func reviveState(_ json: JSON) -> State {
    var out = State()
    guard let colls = json["colls"]?.objectValue else { return out }
    for (coll, recsJ) in colls {
        guard let recs = recsJ.objectValue else { continue }
        for (id, rec) in recs {
            guard rec.objectValue != nil else { continue }
            var base: [Key: JSON] = ["coll": .string(coll.value), "id": .string(id.value),
                                      "fields": rec["fields"].flatMap { $0.objectValue != nil ? $0 : nil } ?? .object([:])]
            if let a = rec["alive"] { base["alive"] = a }
            mergeChange(&out, raw: .object(base))
            guard let heads = rec["heads"]?.objectValue else { continue }
            for (f, hsJ) in heads {
                guard isName(f.value), let hs = hsJ.arrayValue else { continue }
                for h in hs {
                    guard let a = h.arrayValue, a.count == 3, let hlc = a[1].stringValue, isHlc(hlc), let vv = validVv(a[2]) else { continue }
                    var r = out.colls[coll]?[id] ?? RecordState()
                    r.heads[f] = addHead(r.heads[f] ?? [], Head(a[0], hlc, vv))
                    out.colls[coll, default: [:]][id] = r
                }
            }
        }
    }
    return out
}

/// stateToChanges: re-merging these into an empty state reproduces the state byte for byte.
public func stateToChanges(_ state: State) -> [Change] {
    var out: [Change] = []
    for coll in state.colls.keys.sorted() {
        let recs = state.colls[coll]!
        for id in recs.keys.sorted() {
            let rec = recs[id]!
            if rec.alive != nil || !rec.fields.isEmpty {
                out.append(Change(coll: coll, id: id, alive: rec.alive, fields: rec.fields))
            }
            for f in rec.heads.keys.sorted() {
                for h in rec.heads[f]! { out.append(Change(coll: coll, id: id, fields: [f: Reg(h.value, h.hlc)], vv: h.vv)) }
            }
        }
    }
    return out
}

/// Every HLC appearing in a change.
public func changeHlcs(_ ch: Change) -> [Hlc] {
    (ch.alive.map { [$0.hlc] } ?? []) + ch.fields.values.map { $0.hlc }
}

// ---- reading ----
/// Current value of a register: LWW entry, or the fork winner.
public func registerValue(_ rec: RecordState?, _ name: Key) -> JSON? {
    guard let rec = rec else { return nil }
    if let r = rec.fields[name] { return r.value }
    if let hs = rec.heads[name], let first = hs.first { return first.value }
    return nil
}

// ---- conflict copies (section 5.5) ----
public func copyId(recordId: String, loserHlc: String) -> String {
    var b = [UInt8](SHA256.hash(data: Data((recordId + "|" + loserHlc).utf8)).prefix(16))
    b[6] = (b[6] & 0x0f) | 0x80
    b[8] = (b[8] & 0x3f) | 0x80
    let h = hex(Data(b))
    let c = Array(h)
    func part(_ a: Int, _ z: Int) -> String { String(c[a..<z]) }
    return [part(0, 8), part(8, 12), part(12, 16), part(16, 20), part(20, 32)].joined(separator: "-")
}

/// Days since 1970-01-01 to (year, month, day), proleptic Gregorian (Hinnant's civil_from_days).
private func civil(_ z0: Int) -> (Int, Int, Int) {
    let z = z0 + 719468
    let era = (z >= 0 ? z : z - 146096) / 146097
    let doe = z - era * 146097
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
    let mp = (5 * doy + 2) / 153
    let d = doy - (153 * mp + 2) / 5 + 1
    let m = mp < 10 ? mp + 3 : mp - 9
    return (yoe + era * 400 + (m <= 2 ? 1 : 0), m, d)
}

private func pad2(_ n: Int) -> String { n < 10 ? "0\(n)" : "\(n)" }

/// `T (conflict · <device> · YYYY-MM-DD HH:MM)` with the loser's `l` in UTC. T = title if a non-empty string, else `Untitled`.
public func conflictTitle(_ title: JSON?, loserHlc: String) -> String {
    var t = "Untitled"
    if let s = title?.stringValue, !s.isEmpty { t = s }
    let ms = hlcPhysical(loserHlc)
    let days = ms / 86_400_000
    let rem = (ms % 86_400_000) / 60_000
    let (y, m, d) = civil(days)
    var ys = String(y)
    while ys.count < 4 { ys = "0" + ys }
    return "\(t) (conflict \u{00B7} \(hlcDevice(loserHlc)) \u{00B7} \(ys)-\(pad2(m))-\(pad2(d)) \(pad2(rem / 60)):\(pad2(rem % 60)))"
}

/// A local fork write that no head holds does not land: a head covers it (spec 5.3). Returns the conflict copy that
/// keeps the edit, or nil when the write is a head. "Landed" needs the same hlc, value and vv: a head with the same
/// hlc and another value is not this write. Port of `supersededCopy` in ts/src/merge.ts.
public func supersededCopy(_ state: State, schema: Schema, coll: Key, id: Key, change ch: Change, h: Hlc) -> Change? {
    let cs = collSchema(schema, coll)
    guard let rec = state.colls[coll]?[id] else { return nil }
    let written = cs.fork.filter { ch.fields[$0] != nil }
    let vv = ch.vv ?? [:]
    let landed = written.allSatisfy { f in
        (rec.heads[f] ?? []).contains { exactEqual($0.hlc, h) && exactEqual(canonicalJson($0.value), canonicalJson(ch.fields[f]!.value)) && vvEqual($0.vv, vv) }
    }
    if landed { return nil }
    let H0 = "0000000000000000-" + hlcDevice(h)
    var fields: [Key: Reg] = [:]
    for (r, reg) in rec.fields { fields[r] = Reg(reg.value, H0) }
    for f in cs.fork {
        if let w = ch.fields[f] { fields[f] = Reg(w.value, H0) } else if let v = registerValue(rec, f) { fields[f] = Reg(v, H0) }
    }
    if let tf = cs.titleField, !written.contains(tf) { fields[tf] = Reg(.string(conflictTitle(registerValue(rec, tf), loserHlc: h)), H0) }
    return Change(coll: coll, id: Key(copyId(recordId: id.value, loserHlc: h)), alive: Reg(.bool(true), H0), fields: fields, vv: [:])
}

/// Deterministic conflict copies for forked records, sorted by (coll, id). `only` limits the scan to records that just changed.
public func detectForks(_ state: State, schema: Schema, only: [(Key, Key)]? = nil) -> [Change] {
    var targets: [(Key, Key)] = []
    if let only = only {
        for (c, i) in only where state.colls[c]?[i] != nil { targets.append((c, i)) }
    } else {
        for (c, recs) in state.colls { for i in recs.keys { targets.append((c, i)) } }
    }
    var out: [Key: [Key: Change]] = [:]
    for (coll, id) in targets {
        let cs = collSchema(schema, coll)
        if cs.fork.isEmpty { continue }
        let rec = state.colls[coll]![id]!
        if rec.heads.isEmpty { continue }
        var losers: [Hlc] = []
        for f in cs.fork {
            if let hs = rec.heads[f], hs.count >= 2 {
                for h in hs.dropFirst() where !losers.contains(where: { exactEqual($0, h.hlc) }) { losers.append(h.hlc) }
            }
        }
        for L in losers {
            let cid = Key(copyId(recordId: id.value, loserHlc: L))
            if state.colls[coll]![cid] != nil { continue }
            let H0 = "0000000000000000-" + hlcDevice(L)
            var fields: [Key: Reg] = [:]
            for (r, reg) in rec.fields { fields[r] = Reg(reg.value, H0) }
            if let tf = cs.titleField {
                fields[tf] = Reg(.string(conflictTitle(registerValue(rec, tf), loserHlc: L)), H0)
            }
            for f in cs.fork {
                guard let hs = rec.heads[f], !hs.isEmpty else { continue }
                if cs.titleField == f { continue }
                let h = hs.first(where: { exactEqual($0.hlc, L) }) ?? hs[0]
                fields[f] = Reg(h.value, H0)
            }
            out[coll, default: [:]][cid] = Change(coll: coll, id: cid, alive: Reg(.bool(true), H0), fields: fields, vv: [:])
        }
    }
    return out.keys.sorted().flatMap { c in out[c]!.keys.sorted().map { out[c]![$0]! } }
}

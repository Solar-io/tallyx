// Writer rules for local changes (spec section 5.3), including field-group mapping. Port of ts/src/writer.ts.
import Foundation

public enum Op {
    case create(coll: Key, id: Key, fields: [Key: JSON] = [:])
    case edit(coll: Key, id: Key, fields: [Key: JSON])
    case delete(coll: Key, id: Key)
    case restore(coll: Key, id: Key)
}

/// Starting `vvSelf` for a store written before it was persisted (spec 5.3, 11.15). A constant, never taken from the
/// heads: they are peer-written. It is above every honest counter, and a planted counter cannot reach it.
public let forkCounterSeed = 1 << 40

/// Build the change for a local operation. `h` is the single HLC ticked for this change, and `vvSelf` is this
/// device's persisted largest own vv entry (spec 5.3). A caller persists `vvSelf` as the fork write's own entry.
/// Plain field names that belong to a schema group are folded into that group's register, overlaid on the
/// group's current value, so a group is always written whole.
public func buildChange(state: State, schema: Schema, device: String, h: Hlc, op: Op, vvSelf: Int) throws -> Change {
    let coll: Key, id: Key
    switch op {
    case .create(let c, let i, _), .edit(let c, let i, _), .delete(let c, let i), .restore(let c, let i): coll = c; id = i
    }
    let cs = collSchema(schema, coll)
    let rec = state.colls[coll]?[id]
    var ch = Change(coll: coll, id: id)
    var input: [Key: JSON] = [:]
    switch op {
    case .delete:
        ch.alive = Reg(.bool(false), h)
        return ch
    case .restore:
        ch.alive = Reg(.bool(true), h)
        return ch
    case .create(_, _, let f):
        ch.alive = Reg(.bool(true), h)
        input = f
    case .edit(_, _, let f):
        if cs.editRevives { ch.alive = Reg(.bool(true), h) }
        input = f
    }
    var memberOf: [Key: Key] = [:]
    for (g, members) in cs.groups { for m in members { memberOf[m] = g } }
    var groupVals: [Key: [Key: JSON]] = [:]
    for (name, value) in input {
        guard let g = memberOf[name] else { ch.fields[name] = Reg(value, h); continue }
        if groupVals[g] == nil { groupVals[g] = registerValue(rec, g)?.objectValue ?? [:] }
        groupVals[g]![name] = value
    }
    for (g, v) in groupVals { ch.fields[g] = Reg(.object(v), h) }
    if cs.fork.contains(where: { ch.fields[$0] != nil }) { ch.vv = try nextVv(rec, forkRegs: cs.fork, device: Key(device), vvSelf: vvSelf) }
    return ch
}

/// vv for a fork write (spec 5.3): this device's entry is vvSelf + 1; every other entry is the pointwise max over
/// every head of every fork register. This device's entry in the heads is ignored, so a planted counter cannot block it.
/// Throws when vvSelf + 1 would pass 2^53-2, the largest counter a receiver accepts (5.2): the write is refused.
public func nextVv(_ rec: RecordState?, forkRegs: [Key], device: Key, vvSelf: Int) throws -> VV {
    var vv = VV()
    if let rec = rec {
        for f in forkRegs { for hd in rec.heads[f] ?? [] { for (k, n) in hd.vv where k != device { vv[k] = max(vv[k] ?? 0, n) } } }
    }
    guard vvSelf >= 0, vvSelf + 1 <= 9007199254740990 else { throw DevsyncError("vv counter exhausted") }
    vv[device] = vvSelf + 1
    return vv
}

import Foundation
import DevsyncCore

/// The web's src/lib/devsync/keepBoth.ts: two devices that change a task's notes (or title) apart from
/// each other keep BOTH texts. Each notes or title edit also writes the writer's own version register
/// (`nv.<device>`, `tv.<device>`: `{t: value as written, s: {device: hlc seen}}`). Two versions neither of which saw
/// the other were written apart, and the older text becomes a copy of the task. The register shape and the
/// copy's id must match the web's.
public enum KeepBoth {
    public static let suffix = " (conflict copy)"
    static let fields = [("title", "tv."), ("notes", "nv.")]
    private static let maxVersionChars = 120_000
    /// A copy is a plain task: a second series or a second reminder would act twice. `kc` marks a kept
    /// copy (`KeptEdits.swift`); a copy of one is not one.
    private static let notCopied: Set<String> = ["series", "reminderAt", "kc"]

    /// Whether a conflict copy takes this register of the task.
    static func copies(_ name: Key) -> Bool {
        !notCopied.contains(name.value) && !fields.contains { name.value.hasPrefix($0.1) }
    }

    struct Version { let device: String; let hlc: String; let value: JSON; let seen: [String: String] }

    private static func versions(_ rec: RecordState, _ prefix: String) -> [Version] {
        rec.fields.compactMap { name, reg in
            guard name.value.hasPrefix(prefix), let v = reg.value.objectValue else { return nil }
            var seen: [String: String] = [:]
            for (d, h) in v["s"]?.objectValue ?? [:] { if let h = h.stringValue { seen[d.value] = h } }
            return Version(device: String(name.value.dropFirst(prefix.count)), hlc: reg.hlc, value: v["t"] ?? .null, seen: seen)
        }
    }

    /// The version registers to write with an edit of `edit`, made over what `rec` holds now.
    public static func versionFields(_ rec: RecordState?, device: String, edit: [Key: JSON]) -> [Key: JSON] {
        var out: [Key: JSON] = [:]
        for (field, prefix) in fields {
            guard let new = edit[Key(field)] else { continue }
            var seen: [String: String] = [:]
            func see(_ d: String, _ h: String) { if d != device, (seen[d] ?? "") < h { seen[d] = h } }
            for v in rec.map({ versions($0, prefix) }) ?? [] {
                see(v.device, v.hlc)
                for (d, h) in v.seen { see(d, h) }
            }
            let value: JSON = jsonLength(new) <= maxVersionChars ? new : .null
            let s = Dictionary(uniqueKeysWithValues: seen.map { (Key($0.key), JSON.string($0.value)) })
            out[Key(prefix + device)] = .object(["t": value, "s": .object(s)])
        }
        return out
    }

    /// What a person reads: the same words in the web's and the iPhone's note shapes are one text.
    private static func text(_ field: String, _ value: JSON?) -> String {
        field == "notes" ? notesPlainText(value) ?? "" : value?.stringValue ?? ""
    }

    /// The texts of `field` that were written apart from the newest one and are not on the task.
    static func lost(_ rec: RecordState, field: String, prefix: String) -> [Version] {
        let all = versions(rec, prefix)
        let heads = all.filter { v in !all.contains { $0.device != v.device && ($0.seen[v.device] ?? "") >= v.hlc } }
        guard heads.count > 1, let newest = heads.max(by: { $0.hlc < $1.hlc }) else { return [] }
        let same = [text(field, newest.value), text(field, rec.fields[Key(field)]?.value)]
        return heads.filter { $0.device != newest.device && !text(field, $0.value).isEmpty && !same.contains(text(field, $0.value)) }
    }

    /// The conflict copies `state` calls for and does not hold. A deleted copy is held. A copy is stamped
    /// from the write it keeps, with the lowest time, so every device makes the same one and any real edit
    /// or delete of it wins: merge these with `Engine.merge(stamped:)`, never as ordinary writes.
    public static func missingCopies(_ state: State) -> [Change] {
        var out: [Change] = []
        for (id, rec) in state.colls[TallyxSchema.tasks] ?? [:] where isVisible(rec) {
            var byWrite: [String: [String: JSON]] = [:]
            for (field, prefix) in fields {
                for v in lost(rec, field: field, prefix: prefix) { byWrite[v.hlc, default: [:]][field] = v.value }
            }
            for (hlc, texts) in byWrite {
                let copy = Key(copyId(recordId: id.value, loserHlc: hlc))
                if state.colls[TallyxSchema.tasks]?[copy] != nil { continue }
                let h0 = KeptEdits.zero + hlcDevice(hlc)
                var change = Change(coll: TallyxSchema.tasks, id: copy, alive: Reg(.bool(true), h0))
                for (name, reg) in rec.fields where copies(name) { change.fields[name] = Reg(reg.value, h0) }
                let title = texts["title"]?.stringValue ?? rec.fields["title"]?.value.stringValue ?? ""
                change.fields["title"] = Reg(.string(title + suffix), h0)
                if let notes = texts["notes"] { change.fields["notes"] = Reg(notes, h0) }
                out.append(change)
            }
        }
        return out
    }
}

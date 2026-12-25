import Foundation
import DevsyncCore

/// A copy of a device library in the web app's backup file format, so that losing every device does not have to
/// mean losing the tasks. It holds tasks only: never the library key or the sign-in token.
public enum DeviceBackup {
    public static func json(_ state: State, now: Date = Date()) -> Data {
        let reader = StateReader(state)
        func rows(_ coll: Key) -> [JSON] {
            (state.colls[coll] ?? [:]).keys.sorted().compactMap { TaskRegisters.row(coll: coll, id: $0.value, reader: reader).map(JSON.object) }
        }
        let tasks = rows(TallyxSchema.tasks), categories = rows(TallyxSchema.categories), tags = rows(TallyxSchema.tags)
        let file: JSON = .object([
            "type": .string("tallyx-backup"), "version": .number(2), "capturedAt": .string(TaskRegisters.iso(now)),
            "counts": .object(["tasks": .number(Double(tasks.count)), "categories": .number(Double(categories.count)), "tags": .number(Double(tags.count))]),
            "tasks": .array(tasks), "categories": .array(categories), "tags": .array(tags),
        ])
        return Data(canonicalJson(file).utf8)
    }
}

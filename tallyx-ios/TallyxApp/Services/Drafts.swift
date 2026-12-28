import Foundation

/// What was typed into "Add task" and not yet added, kept per library so that closing the sheet by accident,
/// or the app being ended, does not lose it (the web keeps the same). Cancel throws it away.
struct QuickAddDraft: Codable, Equatable {
    var title = ""
    var notes = ""

    private static func key(_ library: String) -> String { "quickAdd.draft." + library }

    static func load(_ library: String, from defaults: UserDefaults = .standard) -> QuickAddDraft {
        defaults.data(forKey: key(library)).flatMap { try? JSONDecoder().decode(QuickAddDraft.self, from: $0) } ?? QuickAddDraft()
    }

    func store(_ library: String, in defaults: UserDefaults = .standard) {
        if title.isEmpty && notes.isEmpty { defaults.removeObject(forKey: Self.key(library)) }
        else { defaults.set(try? JSONEncoder().encode(self), forKey: Self.key(library)) }
    }
}

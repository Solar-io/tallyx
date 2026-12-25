import SwiftUI

private struct LibraryWriterKey: EnvironmentKey {
    @MainActor static var defaultValue: any LibraryWriter { UnavailableWriter() }
}

public extension EnvironmentValues {
    /// The writer for the active library. Views call this instead of mutating entities.
    var libraryWriter: any LibraryWriter {
        get { self[LibraryWriterKey.self] }
        set { self[LibraryWriterKey.self] = newValue }
    }
}

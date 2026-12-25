// TallyxCore - Shared Swift Package for tallyx iOS/macOS apps

// Re-export all public types for easy importing

// Models
@_exported import struct Foundation.Date
@_exported import struct Foundation.URL

// This file serves as the main entry point for the TallyxCore module.
// All public types from submodules are automatically available when
// importing TallyxCore.

public enum TallyxCore {
    public static let version = "1.0.0"
}

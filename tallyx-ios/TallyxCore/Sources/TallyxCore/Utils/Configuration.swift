import Foundation

// MARK: - Configuration

public enum Configuration {
    // MARK: - Environment

    public enum Environment: String, CaseIterable {
        case development = "Development"
        case production = "Production"

        /// The default environment based on build configuration
        public static var defaultEnvironment: Environment {
            #if DEBUG
            return .development
            #else
            return .production
            #endif
        }

        /// The currently selected environment (can be overridden in settings)
        public static var current: Environment {
            get {
                if let savedValue = UserDefaults.standard.string(forKey: "app.environment"),
                   let env = Environment(rawValue: savedValue) {
                    return env
                }
                return defaultEnvironment
            }
            set {
                UserDefaults.standard.set(newValue.rawValue, forKey: "app.environment")
            }
        }

        public var displayName: String {
            rawValue
        }

        public var shortName: String {
            switch self {
            case .development: return "DEV"
            case .production: return "PROD"
            }
        }
    }

    // MARK: - Build settings
    //
    // Server URLs and Supabase credentials are NOT in source. They come from the
    // Xcode build configuration (tallyx-ios/Config/Tallyx.xcconfig, overridden by the
    // gitignored Config/Local.xcconfig), which the app target copies into Info.plist
    // as TallyxDevServerURL / TallyxProdServerURL / TallyxSupabaseURL /
    // TallyxSupabaseAnonKey. See Config/Local.xcconfig.example.

    /// Reads a string from the main bundle's Info.plist. An empty value or an
    /// unresolved `$(VAR)` placeholder counts as unset.
    static func buildSetting(_ key: String) -> String? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: key) as? String else { return nil }
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.isEmpty || value.hasPrefix("$(") { return nil }
        return value
    }

    /// Base URL (no `/api`) of the server used by the Development environment.
    public static var developmentServerURL: URL {
        buildSetting("TallyxDevServerURL").flatMap(URL.init(string:)) ?? URL(string: "http://localhost:5350")!
    }

    /// Base URL (no `/api`) of the server used by the Production environment.
    public static var productionServerURL: URL {
        buildSetting("TallyxProdServerURL").flatMap(URL.init(string:)) ?? URL(string: "https://tallyx.example.com")!
    }

    /// Base URL of the server for the currently selected environment.
    public static var serverURL: URL {
        switch Environment.current {
        case .development: return developmentServerURL
        case .production: return productionServerURL
        }
    }

    /// A build for someone who runs the server: offers signing in to it on a new install. Off by default.
    public static var serverSignIn: Bool { buildSetting("TallyxServerSignIn")?.uppercased() == "YES" }

    // MARK: - Supabase

    public static var supabaseURL: String {
        buildSetting("TallyxSupabaseURL") ?? "https://your-project.supabase.co"
    }

    public static var supabaseAnonKey: String {
        buildSetting("TallyxSupabaseAnonKey") ?? ""
    }

    // MARK: - API

    public static var apiConfiguration: APIConfiguration {
        switch Environment.current {
        case .development:
            return .development
        case .production:
            return .production
        }
    }

    public static var apiBaseURL: URL {
        apiConfiguration.baseURL
    }

    // MARK: - OAuth

    public static let oauthCallbackScheme = "tallyx"
    public static let oauthCallbackURL = URL(string: "tallyx://auth/callback")!

    // MARK: - Public links

    /// The project's own pages. Fixed, not the server this build signs in to.
    public static let websiteURL = URL(string: "https://tallyx.io")!
    public static let privacyPolicyURL = URL(string: "https://tallyx.io/privacy/")!

    // MARK: - App Info

    public static let appName = "Tallyx"
    public static var bundleIdentifier: String { Bundle.main.bundleIdentifier ?? "io.tallyx.app" }
}

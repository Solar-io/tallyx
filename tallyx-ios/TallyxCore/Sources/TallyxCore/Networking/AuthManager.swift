import Foundation
import AuthenticationServices
import Supabase
#if canImport(UIKit)
import UIKit
#endif

// MARK: - Auth Error

public enum AuthError: Error, LocalizedError {
    case cancelled
    case failed(String)
    case noSession
    case tokenRefreshFailed

    public var errorDescription: String? {
        switch self {
        case .cancelled:
            return "Authentication was cancelled."
        case .failed(let message):
            return message
        case .noSession:
            return "No active session."
        case .tokenRefreshFailed:
            return "Failed to refresh authentication token."
        }
    }
}

// MARK: - Auth Manager

@MainActor
public final class AuthManager: ObservableObject {
    @Published public private(set) var isAuthenticated = false
    @Published public private(set) var isLoading = true
    @Published public private(set) var user: User?
    @Published public private(set) var session: Session?

    private let supabase: SupabaseClient
    private let apiClient: APIClient
    private let keychain: KeychainHelper

    public static let shared = AuthManager()

    /// Who was signed in when the app started, read before anyone can sign in or out.
    public let restoredUserId: String?

    private init() {
        self.supabase = SupabaseClient(
            supabaseURL: URL(string: Configuration.supabaseURL)!,
            supabaseKey: Configuration.supabaseAnonKey
        )
        self.apiClient = APIClient(configuration: Configuration.apiConfiguration)
        self.keychain = KeychainHelper.standard
        self.restoredUserId = supabase.auth.currentSession?.user.id.uuidString

        Task {
            await checkAuthState()
        }
    }

    // MARK: - Auth State

    private func checkAuthState() async {
        print("[AuthManager] checkAuthState starting...")
        isLoading = true
        defer {
            isLoading = false
            print("[AuthManager] checkAuthState complete - isLoading=false, isAuthenticated=\(isAuthenticated)")
        }

        do {
            print("[AuthManager] Fetching session from Supabase...")
            let session = try await supabase.auth.session
            print("[AuthManager] Got session from Supabase - userId: \(session.user.id)")
            await handleSession(session)
        } catch {
            print("[AuthManager] checkAuthState failed: \(error)")
            isAuthenticated = false
            user = nil
            self.session = nil
        }
    }

    private func handleSession(_ session: Supabase.Session) async {
        print("[AuthManager] handleSession called")
        guard let email = session.user.email else {
            print("[AuthManager] No email in session - setting isAuthenticated=false")
            isAuthenticated = false
            return
        }

        print("[AuthManager] Creating local session - email: \(email)")
        self.session = Session(
            userId: session.user.id.uuidString,
            email: email,
            accessToken: session.accessToken,
            refreshToken: session.refreshToken,
            expiresAt: Date(timeIntervalSince1970: session.expiresAt)
        )
        print("[AuthManager] Session created - expiresAt: \(self.session!.expiresAt)")

        self.user = User(
            id: session.user.id.uuidString,
            email: email,
            name: session.user.userMetadata["full_name"]?.stringValue
        )

        print("[AuthManager] Setting access token on internal apiClient...")
        await apiClient.setAccessToken(session.accessToken)
        isAuthenticated = true
        print("[AuthManager] isAuthenticated = true")
    }

    // MARK: - Sign In

    public func signInWithGitHub() async throws {
        let url = try await supabase.auth.getOAuthSignInURL(
            provider: .github,
            redirectTo: URL(string: "tallyx://auth/callback")
        )

        let callbackURL = try await performOAuthFlow(url: url)
        try await supabase.auth.session(from: callbackURL)
        await checkAuthState()
    }

    public func signInWithGoogle() async throws {
        let url = try await supabase.auth.getOAuthSignInURL(
            provider: .google,
            redirectTo: URL(string: "tallyx://auth/callback")
        )

        let callbackURL = try await performOAuthFlow(url: url)
        try await supabase.auth.session(from: callbackURL)
        await checkAuthState()
    }

    private func performOAuthFlow(url: URL) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let authSession = ASWebAuthenticationSession(
                url: url,
                callbackURLScheme: "tallyx"
            ) { callbackURL, error in
                if let error = error as? ASWebAuthenticationSessionError {
                    if error.code == .canceledLogin {
                        continuation.resume(throwing: AuthError.cancelled)
                    } else {
                        continuation.resume(throwing: AuthError.failed(error.localizedDescription))
                    }
                } else if let callbackURL = callbackURL {
                    continuation.resume(returning: callbackURL)
                } else {
                    continuation.resume(throwing: AuthError.failed("Unknown error"))
                }
            }

            authSession.presentationContextProvider = WebAuthPresentationContext.shared
            authSession.prefersEphemeralWebBrowserSession = false

            if !authSession.start() {
                continuation.resume(throwing: AuthError.failed("Failed to start authentication session"))
            }
        }
    }

    // MARK: - Sign Out

    public func signOut() async throws {
        try await supabase.auth.signOut()
        await apiClient.setAccessToken(nil)
        keychain.clearTokens()
        isAuthenticated = false
        user = nil
        session = nil
    }

    // MARK: - Token Management

    public func getAccessToken() async throws -> String {
        print("[AuthManager] getAccessToken called")
        guard let session = self.session else {
            print("[AuthManager] ERROR: No session!")
            throw AuthError.noSession
        }

        print("[AuthManager] Session exists - expiresAt: \(session.expiresAt), needsRefresh: \(session.needsRefresh)")
        if session.needsRefresh {
            print("[AuthManager] Token needs refresh - refreshing...")
            try await refreshToken()
            print("[AuthManager] Token refreshed")
        }

        let token = self.session?.accessToken ?? session.accessToken
        print("[AuthManager] Returning token: \(token.prefix(20))...")
        return token
    }

    public func refreshToken() async throws {
        do {
            let session = try await supabase.auth.refreshSession()
            await handleSession(session)
        } catch {
            throw AuthError.tokenRefreshFailed
        }
    }

    // MARK: - Handle Callback URL

    public func handleCallbackURL(_ url: URL) async throws {
        try await supabase.auth.session(from: url)
        await checkAuthState()
    }
}

// MARK: - Presentation Context Provider

#if canImport(UIKit)
private class WebAuthPresentationContext: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = WebAuthPresentationContext()

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        guard let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = windowScene.windows.first(where: { $0.isKeyWindow }) ?? windowScene.windows.first else {
            return UIWindow()
        }
        return window
    }
}
#endif

// MARK: - User Metadata Extension

private extension AnyJSON {
    var stringValue: String? {
        switch self {
        case .string(let value):
            return value
        default:
            return nil
        }
    }
}

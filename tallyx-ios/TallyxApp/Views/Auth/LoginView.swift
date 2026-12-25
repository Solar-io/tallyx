import SwiftUI
import TallyxCore

struct LoginView: View {
    @EnvironmentObject var authManager: AuthManager
    @EnvironmentObject var session: LibrarySession
    @State private var isLoading = false
    @State private var errorMessage: String?

    var body: some View {
        VStack(spacing: 40) {
            Spacer()

            // Wordmark + tagline
            VStack(spacing: 16) {
                Text("Tallyx")
                    .font(InkFont.screenTitle())
                    .tracking(InkFont.screenTitleTracking)
                    .foregroundStyle(InkColor.textPrimary)

                Text("Your tasks, organized.")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textSecondary)
            }

            Spacer()

            // Sign In Buttons (Ink card-surface buttons)
            VStack(spacing: 16) {
                oauthButton(
                    icon: "chevron.left.forwardslash.chevron.right",
                    title: "Continue with GitHub",
                    action: signInWithGitHub
                )

                oauthButton(
                    icon: "g.circle.fill",
                    title: "Continue with Google",
                    action: signInWithGoogle
                )
            }
            .padding(.horizontal, 32)

            Button("Use this device only") {
                try? session.switchToDevice()
            }
            .font(InkFont.label())
            .foregroundStyle(InkColor.textSecondary)
            .disabled(isLoading)

            if isLoading {
                ProgressView()
                    .tint(InkColor.accent)
            }

            if let error = errorMessage {
                Text(error)
                    .font(InkFont.meta())
                    .foregroundStyle(InkColor.priorityHigh)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal)
            }

            Spacer()

            // Footer
            Text("By continuing, you agree to our Terms of Service and Privacy Policy.")
                .font(InkFont.meta(12))
                .foregroundStyle(InkColor.textMuted)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
                .padding(.bottom)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .inkCanvas()
    }

    /// An Ink card-surface OAuth button: hairline outline, Ink label, radius 12.
    private func oauthButton(icon: String, title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Image(systemName: icon)
                Text(title)
                    .font(InkFont.label())
            }
            .frame(maxWidth: .infinity)
            .padding()
            .foregroundStyle(InkColor.textPrimary)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(InkColor.cardSurface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .stroke(InkColor.hairline, lineWidth: 1)
            )
        }
        .disabled(isLoading)
    }

    private func signInWithGitHub() {
        isLoading = true
        errorMessage = nil

        Task {
            do {
                try await authManager.signInWithGitHub()
            } catch AuthError.cancelled {
                // User cancelled, do nothing
            } catch {
                errorMessage = error.localizedDescription
            }
            isLoading = false
        }
    }

    private func signInWithGoogle() {
        isLoading = true
        errorMessage = nil

        Task {
            do {
                try await authManager.signInWithGoogle()
            } catch AuthError.cancelled {
                // User cancelled, do nothing
            } catch {
                errorMessage = error.localizedDescription
            }
            isLoading = false
        }
    }
}

#Preview {
    LoginView()
        .environmentObject(AuthManager.shared)
}

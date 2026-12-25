import SwiftUI

struct SplashView: View {
    var body: some View {
        VStack(spacing: 24) {
            Text("Tallyx")
                .font(InkFont.screenTitle())
                .tracking(InkFont.screenTitleTracking)
                .foregroundStyle(InkColor.textPrimary)

            ProgressView()
                .tint(InkColor.accent)
                .scaleEffect(1.2)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .inkCanvas()
    }
}

#Preview("Dark") {
    SplashView()
        .preferredColorScheme(.dark)
}

#Preview("Light") {
    SplashView()
        .preferredColorScheme(.light)
}

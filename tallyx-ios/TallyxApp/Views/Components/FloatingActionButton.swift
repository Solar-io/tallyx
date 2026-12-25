import SwiftUI

// MARK: - Floating Action Button (Todoist-style)

struct FloatingActionButton: View {
    let action: () -> Void

    @State private var isPressed = false
    // Honor the user-tunable accent (default Ink gold via InkColor.accent).
    @AppStorage("appearance.accentColor") private var accentColorHex = InkColor.accentGoldHex

    private var accentColor: Color {
        Color(hex: accentColorHex.isEmpty ? InkColor.accentGoldHex : accentColorHex)
    }

    var body: some View {
        Button(action: {
            // Haptic feedback
            let impactFeedback = UIImpactFeedbackGenerator(style: .medium)
            impactFeedback.impactOccurred()
            action()
        }) {
            ZStack {
                Circle()
                    .fill(accentColor)
                    .shadow(color: InkColor.canvas.opacity(0.45), radius: 10, x: 0, y: 4)

                Image(systemName: "plus")
                    .font(.system(size: 24, weight: .medium))
                    .foregroundStyle(.white)
            }
            .frame(width: 56, height: 56)
        }
        .buttonStyle(FABButtonStyle())
        .accessibilityLabel("Add task")
    }
}

// MARK: - FAB Button Style (with press animation)

struct FABButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.92 : 1.0)
            .animation(.easeInOut(duration: 0.15), value: configuration.isPressed)
    }
}

// MARK: - FAB Container Modifier

struct FloatingActionButtonContainer<Content: View>: View {
    let showingAddTask: Binding<Bool>
    let content: Content

    init(showingAddTask: Binding<Bool>, @ViewBuilder content: () -> Content) {
        self.showingAddTask = showingAddTask
        self.content = content()
    }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            content

            FloatingActionButton {
                showingAddTask.wrappedValue = true
            }
            .padding(.trailing, 20)
            .padding(.bottom, 20)
        }
    }
}

// MARK: - View Extension for FAB

extension View {
    func withFloatingActionButton(showingAddTask: Binding<Bool>) -> some View {
        FloatingActionButtonContainer(showingAddTask: showingAddTask) {
            self
        }
    }
}

// MARK: - Preview

#Preview {
    ZStack {
        InkColor.canvas
            .ignoresSafeArea()

        VStack {
            Text("Task List")
            Spacer()
        }

        VStack {
            Spacer()
            HStack {
                Spacer()
                FloatingActionButton {
                    print("Add task tapped")
                }
                .padding(.trailing, 20)
                .padding(.bottom, 20)
            }
        }
    }
}

import SwiftUI
import AVFoundation

enum AppTheme: String, CaseIterable {
    case system = "system"
    case light = "light"
    case dark = "dark"

    var displayName: String {
        switch self {
        case .system: return "System"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }

    var icon: String {
        switch self {
        case .system: return "circle.lefthalf.filled"
        case .light: return "sun.max"
        case .dark: return "moon"
        }
    }

    var colorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

// MARK: - Completion Sounds

enum CompletionSound: String, CaseIterable {
    case none = "none"
    case pop = "pop"
    case ding = "ding"
    case chime = "chime"
    case success = "success"
    case whoosh = "whoosh"

    var displayName: String {
        switch self {
        case .none: return "None"
        case .pop: return "Pop"
        case .ding: return "Ding"
        case .chime: return "Chime"
        case .success: return "Success"
        case .whoosh: return "Whoosh"
        }
    }

    var systemSoundID: SystemSoundID? {
        switch self {
        case .none: return nil
        case .pop: return 1104
        case .ding: return 1057
        case .chime: return 1025
        case .success: return 1001
        case .whoosh: return 1001
        }
    }

    func play() {
        guard let soundID = systemSoundID else { return }
        AudioServicesPlaySystemSound(soundID)
    }
}

// MARK: - Main View

struct AppearanceSettingsView: View {
    var body: some View {
        List {
            ThemeSection()
            AccentColorSection()
            DisplayOptionsSection()
            SoundSettingsSection()
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Appearance")
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Theme Section

struct ThemeSection: View {
    @AppStorage("appearance.theme") private var selectedTheme = AppTheme.system.rawValue

    var body: some View {
        Section {
            ForEach(AppTheme.allCases, id: \.self) { theme in
                ThemeRow(theme: theme, isSelected: selectedTheme == theme.rawValue) {
                    selectedTheme = theme.rawValue
                }
            }
        } header: {
            Text("Theme").inkGroupHeader()
        }
        .listRowBackground(InkColor.cardSurface)
    }
}

struct ThemeRow: View {
    @Environment(\.inkAccent) private var accent
    let theme: AppTheme
    let isSelected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Image(systemName: theme.icon)
                    .foregroundStyle(InkColor.textSecondary)
                    .frame(width: 24)

                Text(theme.displayName)
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)

                Spacer()

                if isSelected {
                    Image(systemName: "checkmark")
                        .foregroundStyle(accent)
                }
            }
        }
    }
}

// MARK: - Accent Color Section

struct AccentColorSection: View {
    // Default is Ink gold (plan §2 accent decision); InkColor.accent reads this key.
    @AppStorage("appearance.accentColor") private var accentColorHex = InkColor.accentGoldHex

    private let accentColors = [
        "#E8B43C", "#EF4444", "#F97316", "#F59E0B", "#84CC16",
        "#22C55E", "#14B8A6", "#06B6D4", "#3B82F6",
        "#8B5CF6", "#A855F7", "#EC4899"
    ]

    var body: some View {
        Section {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 6), spacing: 12) {
                ForEach(accentColors, id: \.self) { color in
                    ColorCircle(color: color, isSelected: accentColorHex == color) {
                        accentColorHex = color
                    }
                }
            }
            .padding(.vertical, 8)
        } header: {
            Text("Accent Color").inkGroupHeader()
        }
        .listRowBackground(InkColor.cardSurface)
    }
}

struct ColorCircle: View {
    let color: String
    let isSelected: Bool
    let action: () -> Void

    /// What VoiceOver calls each swatch.
    static func name(of hex: String) -> String {
        ["#E8B43C": "Gold", "#EF4444": "Red", "#F97316": "Orange", "#F59E0B": "Amber", "#84CC16": "Lime",
         "#22C55E": "Green", "#14B8A6": "Teal", "#06B6D4": "Cyan", "#3B82F6": "Blue", "#8B5CF6": "Violet",
         "#A855F7": "Purple", "#EC4899": "Pink"][hex] ?? "Custom"
    }

    var body: some View {
        Circle()
            .fill(Color(hex: color))
            .frame(width: 40, height: 40)
            .overlay {
                if isSelected {
                    // Intentional white-on-color contrast (filled chip), per plan §I.
                    Image(systemName: "checkmark")
                        .foregroundStyle(.white)
                        .fontWeight(.bold)
                }
            }
            .overlay(
                Circle().stroke(InkColor.hairline, lineWidth: 1)
            )
            .onTapGesture(perform: action)
            .accessibilityElement()
            .accessibilityLabel("\(Self.name(of: color)) accent color")
            .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    }
}

// MARK: - Display Options Section

struct DisplayOptionsSection: View {
    @AppStorage("appearance.compactMode") private var compactMode = false
    @AppStorage("appearance.showTaskCounts") private var showTaskCounts = true
    @AppStorage("appearance.showDueDates") private var showDueDates = true
    @AppStorage("appearance.showPriorityIndicators") private var showPriorityIndicators = true

    var body: some View {
        Section {
            DisplayToggle(
                isOn: $compactMode,
                icon: "rectangle.compress.vertical",
                title: "Compact Mode",
                subtitle: "Show more tasks on screen"
            )

            DisplayToggle(
                isOn: $showTaskCounts,
                icon: "number.circle",
                title: "Task Counts",
                subtitle: "Show task counts in lists"
            )

            DisplayToggle(
                isOn: $showDueDates,
                icon: "calendar",
                title: "Due Dates",
                subtitle: "Show due dates on task rows"
            )

            DisplayToggle(
                isOn: $showPriorityIndicators,
                icon: "flag",
                title: "Priority Indicators",
                subtitle: "Show priority flags on tasks"
            )
        } header: {
            Text("Display Options").inkGroupHeader()
        }
        .listRowBackground(InkColor.cardSurface)
    }
}

struct DisplayToggle: View {
    @Environment(\.inkAccent) private var accent
    @Binding var isOn: Bool
    let icon: String
    let title: String
    let subtitle: String

    var body: some View {
        Toggle(isOn: $isOn) {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(InkFont.body(15))
                        .foregroundStyle(InkColor.textPrimary)
                    Text(subtitle)
                        .font(InkFont.meta())
                        .foregroundStyle(InkColor.textSecondary)
                }
            } icon: {
                Image(systemName: icon)
                    .foregroundStyle(InkColor.textSecondary)
            }
        }
        .tint(accent)
    }
}

// MARK: - Sound Settings Section

struct SoundSettingsSection: View {
    @AppStorage("appearance.completionSound") private var completionSound = CompletionSound.pop.rawValue

    var body: some View {
        Section {
            ForEach(CompletionSound.allCases, id: \.self) { sound in
                SoundRow(sound: sound, isSelected: completionSound == sound.rawValue) {
                    completionSound = sound.rawValue
                    sound.play()
                }
            }
        } header: {
            Text("Sounds").inkGroupHeader()
        }
        .listRowBackground(InkColor.cardSurface)
    }
}

struct SoundRow: View {
    @Environment(\.inkAccent) private var accent
    let sound: CompletionSound
    let isSelected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Image(systemName: sound == .none ? "speaker.slash" : "speaker.wave.2")
                    .foregroundStyle(sound == .none ? InkColor.textMuted : InkColor.textSecondary)
                    .frame(width: 24)

                Text(sound.displayName)
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)

                Spacer()

                if isSelected {
                    Image(systemName: "checkmark")
                        .foregroundStyle(accent)
                }
            }
        }
    }
}

#Preview("Dark") {
    NavigationStack {
        AppearanceSettingsView()
    }
    .preferredColorScheme(.dark)
}

#Preview("Light") {
    NavigationStack {
        AppearanceSettingsView()
    }
    .preferredColorScheme(.light)
}

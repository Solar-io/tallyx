import SwiftUI
import TallyxCore

// MARK: - Repeat

/// How a task repeats: the same choices as the web's repeat picker. Never switches it off.
struct RepeatPickerView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.inkAccent) private var accent
    @Binding var pattern: RecurrencePattern?
    let dueDate: Date?

    private static let kinds = [("daily", "Daily"), ("weekly", "Weekly"), ("monthly", "Monthly"), ("yearly", "Yearly")]

    var body: some View {
        Form {
            Section {
                option("Never", isOn: pattern == nil, id: "never") { pattern = nil }
                ForEach(Self.kinds, id: \.0) { kind, name in
                    option(name, isOn: pattern?.pattern == kind, id: kind) {
                        if pattern == nil { pattern = RecurrencePattern(pattern: kind, interval: 1) } else { pattern?.pattern = kind }
                    }
                }
            } footer: {
                if let pattern {
                    Text(nextLine(pattern))
                        .inkMeta()
                        .accessibilityIdentifier("repeat.next")
                }
            }

            if let pattern {
                howOften(pattern)
                ending(pattern)
            }
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas.ignoresSafeArea())
        .navigationTitle("Repeat")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") { dismiss() }
                    .foregroundStyle(accent)
            }
        }
    }

    // MARK: Which

    private func option(_ name: String, isOn: Bool, id: String, choose: @escaping () -> Void) -> some View {
        Button {
            withAnimation { choose() }
        } label: {
            HStack {
                Text(name)
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
                Spacer()
                if isOn {
                    Image(systemName: "checkmark")
                        .foregroundStyle(accent)
                }
            }
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityIdentifier("repeat.\(id)")
        .listRowBackground(InkColor.cardSurface)
    }

    private func nextLine(_ pattern: RecurrencePattern) -> String {
        guard let next = pattern.next(due: dueDate, completed: Date()) else {
            return "Complete it today and it will not come back: the end date comes first."
        }
        return "Complete it today and the next one is due \(next.formatted(.dateTime.weekday(.wide).month(.wide).day()))."
    }

    // MARK: How often

    private func howOften(_ pattern: RecurrencePattern) -> some View {
        Section {
            Stepper(value: Binding(get: { pattern.interval }, set: { self.pattern?.interval = $0 }), in: 1...99) {
                Text(RecurrencePattern(pattern: pattern.pattern, interval: pattern.interval).words)
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
            }
            .accessibilityIdentifier("repeat.interval")
            .listRowBackground(InkColor.cardSurface)

            if pattern.pattern == "weekly" { weekdays(pattern) }
            if pattern.pattern == "monthly" { monthDay(pattern) }
        } header: {
            Text("How often").inkGroupHeader()
        } footer: {
            if pattern.pattern == "weekly", (pattern.weekDays ?? []).isEmpty {
                Text("With no day picked, it repeats on the weekday it is due.").inkMeta()
            }
        }
    }

    /// Stored as 0 to 6 with Sunday 0, as on the web; shown from the first day of the week here.
    private func weekdays(_ pattern: RecurrencePattern) -> some View {
        let calendar = Calendar.current
        let days = (0..<7).map { ($0 + calendar.firstWeekday - 1) % 7 }
        let picked = Set(pattern.weekDays ?? [])
        return HStack(spacing: 6) {
            ForEach(days, id: \.self) { day in
                let isOn = picked.contains(day)
                Button {
                    let now = isOn ? picked.subtracting([day]) : picked.union([day])
                    self.pattern?.weekDays = now.isEmpty ? nil : now.sorted()
                } label: {
                    Text(calendar.veryShortStandaloneWeekdaySymbols[day])
                        .font(InkFont.label())
                        .foregroundStyle(isOn ? InkColor.cardSurface : InkColor.textPrimary)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(isOn ? InkColor.textPrimary : InkColor.durationPillBg)
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(calendar.standaloneWeekdaySymbols[day])
                .accessibilityAddTraits(isOn ? .isSelected : [])
                .accessibilityIdentifier("repeat.day.\(day)")
            }
        }
        .padding(.vertical, 4)
        .listRowBackground(InkColor.cardSurface)
    }

    private func monthDay(_ pattern: RecurrencePattern) -> some View {
        // 0 is the day it is due, 32 the last day of the month
        let choice = Binding<Int>(
            get: {
                switch pattern.monthDay {
                case .day(let n): return n
                case .last: return 32
                case nil: return 0
                }
            },
            set: { self.pattern?.monthDay = $0 == 0 ? nil : $0 == 32 ? .last : .day($0) }
        )
        return Picker(selection: choice) {
            Text("Same as due date").tag(0)
            Text("Last day").tag(32)
            ForEach(1...31, id: \.self) { Text(RecurrencePattern.ordinal($0)).tag($0) }
        } label: {
            Text("On day")
                .font(InkFont.body(15))
                .foregroundStyle(InkColor.textPrimary)
        }
        .tint(InkColor.textSecondary)
        .accessibilityIdentifier("repeat.monthDay")
        .listRowBackground(InkColor.cardSurface)
    }

    // MARK: End date and what the next date counts from

    private func ending(_ pattern: RecurrencePattern) -> some View {
        Section {
            Toggle(isOn: Binding(
                get: { pattern.endDate != nil },
                set: { on in
                    withAnimation {
                        self.pattern?.end(on: on ? Calendar.current.date(byAdding: .month, value: 1, to: max(dueDate ?? Date(), Date())) : nil)
                    }
                }
            )) {
                Text("End date")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
            }
            .tint(accent)
            .accessibilityIdentifier("repeat.ends")
            .listRowBackground(InkColor.cardSurface)

            if let end = pattern.endDay() {
                DatePicker("Last day", selection: Binding(get: { end }, set: { self.pattern?.end(on: $0) }), displayedComponents: [.date])
                    .font(InkFont.body(15))
                    .tint(accent)
                    .listRowBackground(InkColor.cardSurface)
            }

            Toggle(isOn: Binding(
                get: { pattern.baseOnCompletion == true },
                set: { self.pattern?.baseOnCompletion = $0 ? true : nil }
            )) {
                Text("Base on completion")
                    .font(InkFont.body(15))
                    .foregroundStyle(InkColor.textPrimary)
            }
            .tint(accent)
            .accessibilityIdentifier("repeat.baseOnCompletion")
            .listRowBackground(InkColor.cardSurface)
        } footer: {
            Text("Base on completion counts the next date from the day you complete the task, not from the day it was due.").inkMeta()
        }
    }
}

// MARK: - Repeat mark on a row

struct RepeatMark: View {
    let pattern: RecurrencePattern

    var body: some View {
        Image(systemName: "repeat")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(InkColor.textSecondary)
            .accessibilityLabel("Repeats: \(pattern.words)")
    }
}

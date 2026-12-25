import SwiftUI
import CoreImage.CIFilterBuiltins
import VisionKit
import TallyxCore

/// Settings > Where your tasks live > Sync and devices (device library only). Functional, not polished: the
/// designer restyles it. All behaviour is in `DeviceSyncViewModel` and `DeviceLibraryRuntime`.
struct DeviceSyncSettingsView: View {
    @StateObject private var model: DeviceSyncViewModel
    @ObservedObject private var runtime: DeviceLibraryRuntime
    @ObservedObject private var session: LibrarySession
    @Environment(\.inkAccent) private var accent
    @State private var confirmDeleteRelay = false
    @State private var confirmRemoveDevice = false
    @State private var signInAddress: String?
    @State private var scanning = false
    @State private var advanced = false

    init(runtime: DeviceLibraryRuntime, session: LibrarySession) {
        _model = StateObject(wrappedValue: DeviceSyncViewModel(runtime: runtime, session: session))
        _runtime = ObservedObject(wrappedValue: runtime)
        _session = ObservedObject(wrappedValue: session)
    }

    private var joining: Bool { model.joinRunning || session.joining != nil }
    private var synced: Bool { runtime.config.relayURL != nil }

    var body: some View {
        List {
            if runtime.halted {
                Section { body14("Sync stopped after a key change that did not finish. Close and reopen Tallyx.") }
                    .listRowBackground(InkColor.cardSurface)
            }
            if joining || session.registry.pendingJoin != nil {
                joiningSection
            } else if let c = model.confirm {
                confirmSection(c)
            } else {
                if runtime.config.needsRepair { repairSection }
                if model.needsSignIn || runtime.signInNeeded { signInSection }
                if synced {
                    statusSection
                    if !runtime.devices.isEmpty { devicesSection }
                } else if !runtime.config.needsRepair && runtime.offeredRelayURL != nil {
                    syncMyDevicesSection
                }
                if runtime.hasKey { pairSection }
                joinSection
                if runtime.hasKey { removeSection }
                if synced { backupSection }
                advancedToggle
                // a library that already syncs over Wi-Fi keeps its controls in sight
                if advanced || runtime.config.lanHosting || runtime.config.lanPeer != nil { lanSection }
                if advanced { relaySection }
            }
            if let m = model.message {
                Section { Text(m).font(InkFont.body(14)).foregroundStyle(InkColor.textSecondary).accessibilityIdentifier("sync.message") }
                    .listRowBackground(InkColor.cardSurface)
            }
        }
        .scrollContentBackground(.hidden)
        .background(InkColor.canvas)
        .navigationTitle("Sync and devices")
        .navigationBarTitleDisplayMode(.inline)
        .disabled(model.busy)
        .task { if runtime.config.relayURL != nil { model.refreshDevices() } }
        .sheet(isPresented: $scanning) {
            QRScannerView { code in
                scanning = false
                model.joinCode(code, sameLibrary: runtime.config.needsRepair)
            }
        }
    }

    private var bringLabel: String {
        let n = model.localTaskCount
        return "Bring the \(n) \(n == 1 ? "task" : "tasks") on this device too"
    }

    // MARK: Sections

    private func body14(_ text: String) -> some View {
        Text(text).font(InkFont.body(14)).foregroundStyle(InkColor.textPrimary)
    }

    private var syncMyDevicesSection: some View {
        Section {
            if let info = model.setup {
                body14(limits(info))
                body14("Your tasks are only on your devices. If you lose all of them, the tasks are gone, so save a backup now and then.")
                backupButtons
                if info.requireGate {
                    emailRows
                } else {
                    Button("Turn on sync") { model.turnOnWithoutCode() }.foregroundStyle(accent).accessibilityIdentifier("sync.turnOn")
                }
            } else {
                Button("Sync my devices") { model.startSync() }.foregroundStyle(accent).accessibilityIdentifier("sync.start")
            }
        } header: { Text("Sync").inkGroupHeader() } footer: {
            Text("Tasks are encrypted on your devices before they are sent.").font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
        }
        .listRowBackground(InkColor.cardSurface)
    }

    private func limits(_ i: SharedRelay.Info) -> String {
        var parts: [String] = []
        if let n = i.maxDevices { parts.append("Up to \(n) devices.") }
        if let b = i.personMaxBytes { parts.append("\(ByteCountFormatter.string(fromByteCount: Int64(b), countStyle: .file)) of waiting changes.") }
        if i.untilSynced { parts.append("Changes are deleted from the service once your devices have them.") }
        if let d = i.retentionDays { parts.append("If no device connects for \(d) days, you turn sync on again.") }
        return parts.isEmpty ? "Your devices sync through an encrypted relay." : parts.joined(separator: " ")
    }

    private func confirmSection(_ c: DeviceSyncViewModel.UnfamiliarJoin) -> some View {
        Section {
            body14("This code would sync with an address Tallyx has not used before:")
            Text(c.address).inkMono(size: 13, color: InkColor.textPrimary).accessibilityIdentifier("sync.confirmAddress")
            body14("Only continue if you made this code on your own device. Whoever made it can read what you bring.")
            if model.localTaskCount > 0 && !c.sameLibrary {
                Toggle(bringLabel, isOn: $model.bringUnfamiliar)
                    .accessibilityIdentifier("sync.confirmBring")
            }
            if c.sameLibrary { body14("Your tasks on this iPhone will be sent there.") }
            Button("Use this address and join") { model.confirmJoin() }.foregroundStyle(accent).accessibilityIdentifier("sync.confirmJoin")
            Button("Cancel", role: .cancel) { model.confirm = nil }.foregroundStyle(accent)
        } header: { Text("Check this code").inkGroupHeader() }
        .listRowBackground(InkColor.cardSurface)
    }

    @ViewBuilder private var emailRows: some View {
        if let a = runtime.signInBlockedAddress {
            body14("This library syncs through \(a). To send your email there, choose it under Advanced.")
        } else {
            emailFields
        }
    }

    @ViewBuilder private var emailFields: some View {
        if let a = runtime.unusualSignInAddress { body14("Your email is sent to \(a)") }
        TextField("Your email", text: $model.email)
            .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.emailAddress).textContentType(.emailAddress)
            .accessibilityIdentifier("sync.email")
        if model.codeSent {
            TextField("6-digit code from the email", text: $model.emailCode)
                .keyboardType(.numberPad).textContentType(.oneTimeCode).accessibilityIdentifier("sync.emailCode")
            Button("Continue") { model.confirmCode() }.foregroundStyle(accent)
                .disabled(model.emailCode.isEmpty).accessibilityIdentifier("sync.confirmCode")
        }
        Button(model.codeSent ? "Send a new code" : "Email me a code") { model.sendCode() }.foregroundStyle(accent)
            .disabled(model.email.isEmpty).accessibilityIdentifier("sync.sendCode")
    }

    private var signInSection: some View {
        Section {
            body14("Enter your email to get a new code.")
            emailRows
        } header: { Text("Sign in").inkGroupHeader() }
        .listRowBackground(InkColor.cardSurface)
    }

    private var statusSection: some View {
        Section {
            body14(runtime.statusLine("relay")).accessibilityIdentifier("sync.status")
        } header: { Text("Sync").inkGroupHeader() }
        .listRowBackground(InkColor.cardSurface)
    }

    private var devicesSection: some View {
        Section {
            ForEach(runtime.devices) { d in
                HStack {
                    VStack(alignment: .leading) {
                        body14(d.isSelf ? "\(d.displayName) (this device)" : d.displayName)
                        Text("Last seen \(d.seenAt.formatted(.relative(presentation: .named)))\(d.pending > 0 ? ", \(d.pending) waiting" : "")")
                            .font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
                    }
                    Spacer()
                    if !d.isSelf {
                        Button("Remove") { model.removeListed(d.id) }.buttonStyle(.borderless).foregroundStyle(accent)
                    }
                }
            }
        } header: { Text("Devices").inkGroupHeader() } footer: {
            Text("Remove frees a place in the list. To lock out a lost device, use Remove a lost device.").font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
        }
        .listRowBackground(InkColor.cardSurface)
    }

    private var joiningSection: some View {
        Section {
            if let p = session.joining, !p.devices.isEmpty {
                body14("This library already has as many devices as it allows. Remove one to continue.")
                ForEach(p.devices.filter { !$0.isSelf }) { d in
                    Button("Remove \(d.displayName)", role: .destructive) { model.removeWhileJoining(d.id) }
                }
            } else if joining {
                HStack { ProgressView(); body14(session.joining?.waiting == true ? "Keep Tallyx open on your other device." : "Getting your tasks.") }
                    .accessibilityIdentifier("sync.joining")
                if let n = session.joining?.tasks, n > 0 { body14("\(n) tasks so far") }
            } else {
                body14("A join did not finish.")
                Button("Continue") { model.resumeJoin() }.foregroundStyle(accent)
            }
            Button("Cancel", role: .destructive) { model.cancelJoin() }.accessibilityIdentifier("sync.cancelJoin")
        } header: { Text("Joining").inkGroupHeader() }
        .listRowBackground(InkColor.cardSurface)
    }

    private var repairSection: some View {
        Section {
            body14("This library's key changed, or the sync service no longer has it. Enter or scan the new code from another device, or turn sync on again from this iPhone. Your tasks stay.")
            Button("Enter the new code") { model.join(sameLibrary: true) }
                .foregroundStyle(accent)
                .disabled(model.joinText.isEmpty)
                .accessibilityIdentifier("sync.repair")
            if synced {
                Button("Turn sync on again") { model.turnOnAgain() }.foregroundStyle(accent).accessibilityIdentifier("sync.turnOnAgain")
            }
        } header: { Text("Pair again").inkGroupHeader() }
        .listRowBackground(InkColor.cardSurface)
    }

    @ViewBuilder private var backupButtons: some View {
        if let url = model.backupURL {
            ShareLink("Share the backup file", item: url).foregroundStyle(accent)
        } else {
            Button("Save a backup") { model.prepareBackup() }.foregroundStyle(accent).accessibilityIdentifier("sync.backup")
        }
    }

    private var backupSection: some View {
        Section { backupButtons } header: { Text("Backup").inkGroupHeader() }
            .listRowBackground(InkColor.cardSurface)
    }

    private var advancedToggle: some View {
        Section {
            Button(advanced ? "Hide Advanced" : "Advanced") { advanced.toggle() }.foregroundStyle(accent).accessibilityIdentifier("sync.advanced")
        }
        .listRowBackground(InkColor.cardSurface)
    }

    private var relaySection: some View {
        Section {
            TextField("https://relay.example.com", text: $model.relayText)
                .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                .accessibilityIdentifier("sync.relayURL")
            if runtime.config.relayURL == nil {
                Button("Turn on") { model.turnOnRelay() }
                    .foregroundStyle(accent).accessibilityIdentifier("sync.relayOn")
            } else {
                if let a = runtime.signInBlockedAddress {
                    Button("Sign in to \(a)") { signInAddress = a }.foregroundStyle(accent)
                }
                Button("Turn off") { model.turnOffRelay() }.foregroundStyle(accent)
                Button("Delete relay copy", role: .destructive) { confirmDeleteRelay = true }
            }
        } header: { Text("Relay").inkGroupHeader() } footer: {
            Text("A relay holds only encrypted copies. It cannot read your tasks.").font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
        }
        .listRowBackground(InkColor.cardSurface)
        .alert("Send your email to this address?", isPresented: Binding(get: { signInAddress != nil }, set: { if !$0 { signInAddress = nil } }),
               presenting: signInAddress) { a in
            Button("Use this address") { model.chooseRelayForSignIn(a) }
            Button("Cancel", role: .cancel) {}
        } message: { a in Text("Your email address and the sign-in code will be sent to \(a). Only continue if you know who runs it.") }
        .alert("Delete the relay copy?", isPresented: $confirmDeleteRelay) {
            Button("Delete", role: .destructive) { model.deleteRelayCopy() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Your tasks stay on this iPhone. Other devices that sync through the relay will need a new way to sync.") }
    }

    private var lanSection: some View {
        Section {
            Toggle("Host on this Wi-Fi", isOn: Binding(get: { runtime.config.lanHosting }, set: { model.setLanHosting($0) }))
                .accessibilityIdentifier("sync.lanToggle")
            if runtime.config.lanHosting {
                if let a = model.lanAddress {
                    row("Address", a).accessibilityIdentifier("sync.lanAddress")
                } else {
                    Text("Join Wi-Fi to sync on this network").font(InkFont.body(14)).foregroundStyle(InkColor.textMuted)
                }
                if runtime.portChanged { Text("The port changed. Show the code again on your other devices.").font(InkFont.body(14)).foregroundStyle(InkColor.textPrimary) }
                row("Status", runtime.statusLine("lan"))
                ForEach(runtime.config.webOrigins, id: \.self) { o in
                    HStack { Text(o).inkMono(size: 12, color: InkColor.textPrimary); Spacer()
                        Button { model.removeOrigin(o) } label: { Image(systemName: "minus.circle") }.buttonStyle(.borderless) }
                }
                HStack {
                    TextField("Web app address, https://...", text: $model.originText)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                        .accessibilityIdentifier("sync.originField")
                    Button("Add") { model.addOrigin() }.buttonStyle(.borderless).foregroundStyle(accent)
                        .disabled(model.originText.isEmpty)
                }
            } else if runtime.config.lanPeer != nil {
                row("Syncing with", runtime.config.lanPeer ?? "")
                row("Status", runtime.statusLine("lan"))
            }
        } header: { Text("Local network").inkGroupHeader() } footer: {
            Text("Web app addresses: the web pages allowed to sync with this iPhone. None until you add one.").font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
        }
        .listRowBackground(InkColor.cardSurface)
    }

    private var pairSection: some View {
        Section {
            if let code = model.code {
                Text("Anyone with this code can read and change your tasks. Only enter it on your own devices.")
                    .font(InkFont.body(13)).foregroundStyle(InkColor.textSecondary)
                if let qr = QRImage.make(code) {
                    Image(uiImage: qr).interpolation(.none).resizable().scaledToFit().frame(maxWidth: 220).frame(maxWidth: .infinity)
                        .accessibilityIdentifier("sync.qr")
                }
                Text(code).inkMono(size: 13, color: InkColor.textPrimary).textSelection(.enabled).accessibilityIdentifier("sync.code")
                if runtime.lanAddressMissing { Text("This code has no local network address yet: join Wi-Fi first.").font(InkFont.body(12)).foregroundStyle(InkColor.textMuted) }
                Button("Hide code") { model.showCode = false }.foregroundStyle(accent)
            } else {
                Button("Show code") { model.showCode = true }.foregroundStyle(accent).accessibilityIdentifier("sync.showCode")
            }
        } header: { Text("Add another device").inkGroupHeader() }
        .listRowBackground(InkColor.cardSurface)
    }

    private var joinSection: some View {
        Section {
            TextField("Pairing code", text: $model.joinText)
                .textInputAutocapitalization(.characters).autocorrectionDisabled()
                .font(InkFont.mono(14))
                .onChange(of: model.joinText) { _, new in model.joinTextChanged(new) }
                .accessibilityIdentifier("sync.joinField")
            if model.localTaskCount > 0 && !runtime.config.needsRepair {
                Toggle(bringLabel, isOn: $model.bring)
                    .accessibilityIdentifier("sync.bring")
            }
            Button("Join") { model.join() }.foregroundStyle(accent)
                .disabled(model.joinText.isEmpty).accessibilityIdentifier("sync.join")
            if DataScannerViewController.isSupported {
                Button("Scan a code") { scanning = true }.foregroundStyle(accent)
            }
        } header: { Text("I already use Tallyx").inkGroupHeader() } footer: {
            Text("Paste or scan the code your other device shows.").font(InkFont.body(12)).foregroundStyle(InkColor.textMuted)
        }
        .listRowBackground(InkColor.cardSurface)
    }

    private var removeSection: some View {
        Section {
            if runtime.canRemoveDevice {
                Button("Remove a lost device", role: .destructive) { confirmRemoveDevice = true }
                    .accessibilityIdentifier("sync.removeDevice")
            } else if runtime.hasKey {
                Text("To remove a device, add a relay or host on this iPhone.").font(InkFont.body(14)).foregroundStyle(InkColor.textMuted)
            }
        } header: { Text("Remove a device").inkGroupHeader() }
        .listRowBackground(InkColor.cardSurface)
        .alert("Change this library's key?", isPresented: $confirmRemoveDevice) {
            Button("Change key", role: .destructive) { model.removeDevice() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("This changes your library's key. Every device you keep has to pair again. A lost device keeps what it already has, but gets nothing new.") }
    }

    private func row(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title).font(InkFont.body(15)).foregroundStyle(InkColor.textPrimary)
            Spacer()
            Text(value).inkMono(size: 12, color: InkColor.textMuted)
        }
    }
}

// MARK: - QR

enum QRImage {
    static func make(_ text: String) -> UIImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8)
        f.correctionLevel = "M"
        guard let out = f.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)),
              let cg = CIContext().createCGImage(out, from: out.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

/// Scans a QR code with the camera (VisionKit). Not available on the simulator.
struct QRScannerView: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let vc = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        vc.delegate = context.coordinator
        try? vc.startScanning()
        return vc
    }

    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onCode: (String) -> Void
        private var done = false
        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }
        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !done else { return }
            for case .barcode(let b) in items { if let s = b.payloadStringValue { done = true; onCode(s); return } }
        }
    }
}

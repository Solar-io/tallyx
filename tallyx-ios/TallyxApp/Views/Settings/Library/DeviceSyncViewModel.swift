import SwiftUI
import SwiftData
import TallyxCore
import DevsyncCore

/// Thin glue between the sync settings screens and `DeviceLibraryRuntime` / `LibrarySession`: the text the user
/// is typing, the message to show, and one async function per button. No sync logic lives here.
@MainActor
final class DeviceSyncViewModel: ObservableObject {
    let runtime: DeviceLibraryRuntime
    let session: LibrarySession

    @Published var originText = ""
    @Published var joinText = ""
    @Published var message: String?
    @Published var showCode = false
    @Published var busy = false
    /// What the sync service says about itself, fetched only after "Sync my devices" is tapped.
    @Published var setup: SharedRelay.Info?
    @Published var email = ""
    @Published var emailCode = ""
    @Published var codeSent = false
    /// The service asked for an emailed code for something started here.
    @Published var needsSignIn = false
    @Published var bring = true
    @Published var joinRunning = false
    /// A code naming another relay or a local network host, waiting for the person to say yes.
    @Published var confirm: UnfamiliarJoin?
    @Published var bringUnfamiliar = false

    struct UnfamiliarJoin {
        let code: String
        let sameLibrary: Bool
        let address: String
    }
    @Published var backupURL: URL?

    init(runtime: DeviceLibraryRuntime, session: LibrarySession) {
        self.runtime = runtime
        self.session = session
    }

    var config: LibrarySyncConfig { runtime.config }

    // MARK: Sync my devices

    func startSync() {
        run {
            guard let url = self.runtime.offeredRelayURL else { return }
            self.setup = try await SharedRelay.info(url)
        }
    }

    func sendCode() {
        run {
            try await self.runtime.requestCode(email: self.email)
            self.codeSent = true
        }
    }

    /// Sign in with the emailed code and, for a library that does not sync yet, turn sync on.
    func confirmCode() {
        run {
            try await self.runtime.signIn(email: self.email, code: self.emailCode)
            self.emailCode = ""
            self.codeSent = false
            let again = self.needsSignIn && self.runtime.config.relayURL != nil
            self.needsSignIn = false
            if self.runtime.config.relayURL == nil {
                try await self.runtime.turnOnRelay()
                self.showCode = true
            } else if again {
                self.message = "Signed in. Try that again."
            }
        }
    }

    /// Sync without an emailed code (a relay that asks for none).
    func turnOnWithoutCode() {
        run {
            try await self.runtime.turnOnRelay()
            self.showCode = true
        }
    }

    func turnOnAgain() {
        run {
            try await self.runtime.turnOnAgain()
            self.showCode = true
            self.message = "Sync is on again. Enter the new code on your other devices."
        }
    }

    // MARK: Relay (Advanced)

    func chooseRelayForSignIn(_ address: String) {
        run { try self.runtime.chooseCurrentRelayForSignIn(confirmed: address) }
    }

    func turnOffRelay() {
        run {
            let had = self.runtime.hasKey
            await self.runtime.turnOffRelay()
            // with nothing left to sync through, the key is gone: the other devices cannot come back with it
            if had && !self.runtime.hasKey {
                self.session.notice = "Sync is off. To sync your other devices again, pair each one with a new code."
            }
        }
    }
    func deleteRelayCopy() { run { try await self.runtime.deleteRelayCopy() } }

    // MARK: Devices and backup

    func refreshDevices() { Task { await runtime.refreshDevices() } }
    func removeListed(_ id: String) { run { try await self.runtime.removeListedDevice(id) } }

    /// Write a backup file of this library for the share sheet.
    func prepareBackup() {
        run {
            let state = await (try await self.runtime.engine()).state
            let day = ISO8601DateFormatter.string(from: Date(), timeZone: .current, formatOptions: [.withFullDate])
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("tallyx-backup-\(day).json")
            try DeviceBackup.json(state).write(to: url, options: [.atomic, .completeFileProtection])
            self.backupURL = url
        }
    }

    /// Tasks a join would bring along from this library.
    var localTaskCount: Int { (try? session.container.mainContext.fetchCount(FetchDescriptor<TaskEntity>())) ?? 0 }

    // MARK: Local network

    func setLanHosting(_ on: Bool) { run { try await self.runtime.setLanHosting(on) } }

    func addOrigin() {
        do {
            try runtime.setWebOrigins(runtime.config.webOrigins + [originText])
            originText = ""
            message = nil
        } catch { message = error.localizedDescription }
    }

    func removeOrigin(_ o: String) {
        try? runtime.setWebOrigins(runtime.config.webOrigins.filter { $0 != o })
    }

    /// "192.168.1.20:52000", or nil with no Wi-Fi or a host that is not listening.
    var lanAddress: String? {
        guard runtime.config.lanHosting, let port = runtime.hostPort, let ip = WifiAddress.current() else { return nil }
        return "\(ip):\(port)"
    }

    // MARK: Pairing

    /// The code to show, only after the user asked for it.
    var code: String? { showCode ? try? runtime.pairingCode() : nil }

    func joinTextChanged(_ raw: String) {
        let n = PairingCodeInput.normalise(raw)
        if n != raw { joinText = n }
    }

    func join(sameLibrary: Bool = false) { joinCode(joinText, sameLibrary: sameLibrary) }

    /// Not through `run`: a join can wait for the other device for a long time and must stay cancellable.
    func joinCode(_ code: String, sameLibrary: Bool = false) {
        if let address = session.unfamiliarAddress(code: code) {
            // the confirmation offers what was chosen beside the code, and can still be switched off there
            bringUnfamiliar = bring
            confirm = UnfamiliarJoin(code: code, sameLibrary: sameLibrary, address: address)
            return
        }
        let bring = bring
        whileJoining { try await self.session.join(code: code, sameLibrary: sameLibrary, bring: bring) }
    }

    func confirmJoin() {
        guard let c = confirm else { return }
        confirm = nil
        let bring = bringUnfamiliar
        whileJoining { try await self.session.join(code: c.code, sameLibrary: c.sameLibrary, bring: bring, confirmedAddress: c.address) }
    }

    func resumeJoin() { whileJoining { try await self.session.resumeJoin() } }
    func cancelJoin() { Task { await session.cancelJoin() } }
    func removeWhileJoining(_ id: String) {
        Task {
            do { try await session.removeDeviceWhileJoining(id) } catch { message = error.localizedDescription }
        }
    }

    private func whileJoining(_ work: @escaping () async throws -> JoinOutcome) {
        guard !joinRunning else { return }
        joinRunning = true
        message = nil
        let openBefore = session.mode
        Task {
            do {
                let outcome = try await work()
                joinText = ""
                let done: String
                switch outcome {
                case .updated: done = "Updated how this library syncs."
                case .created: done = "Joined. Your tasks are loaded."
                case .repaired: done = "Paired again. Your tasks are kept."
                }
                // another library is open now: this screen is gone
                if session.mode == openBefore { message = done } else { session.notice = done }
            } catch is CancellationError {
                message = nil
            } catch { message = error.localizedDescription }
            joinRunning = false
        }
    }

    // MARK: Remove a lost device

    func removeDevice() {
        run {
            try await self.runtime.removeDevice()
            self.showCode = true
            // an alert: the foot of this long page is out of sight
            self.session.notice = "Done. Enter the new code on every device you keep."
        }
    }

    // MARK: -

    private func run(_ work: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        message = nil
        Task {
            do { try await work() } catch {
                if (error as? LibrarySyncError) == .signInNeeded { needsSignIn = true }
                AppLog.shared.log(.syncFailed, error: error)
                message = error.localizedDescription
            }
            busy = false
        }
    }
}

import Foundation
@_exported import DevsyncCore
@_exported import DevsyncClient

/// The slice of the devsync `Engine` that `DeviceWriter` uses. Every write in device mode goes through
/// `write`, which is one store transaction (`Delta.local`) on the engine actor.
@MainActor
public protocol DeviceEngine: AnyObject {
    /// A copy of the synced state.
    func currentState() async throws -> State
    /// This device's sync id.
    func currentDevice() async throws -> String
    /// One transaction: apply the ops, commit once, return the changes.
    @discardableResult func write(_ ops: [Op]) async throws -> [Change]
    /// One transaction: merge changes that already carry their stamps (kept copies).
    @discardableResult func merge(_ changes: [Change]) async throws -> [Change]
}

/// Builds the library's `Engine` once, on first use (its initialiser is async and loads the store), and
/// builds a fresh one after `reset()` (the library was wiped, or the engine halted).
@MainActor
public final class EngineHolder {
    private let make: @MainActor () async throws -> Engine
    private var task: Task<Engine, Error>?
    public init(make: @escaping @MainActor () async throws -> Engine) { self.make = make }

    public func get() async throws -> Engine {
        if let t = task { return try await t.value }
        let make = self.make
        let t = Task { @MainActor in try await make() }
        task = t
        do { return try await t.value } catch { task = nil; throw error }
    }

    /// The engine if it has been built already.
    public var existing: Task<Engine, Error>? { task }

    /// Stops the current engine, if any; the next `get()` builds a new one from the store.
    public func reset() async {
        guard let t = task else { return }
        task = nil
        if let e = try? await t.value {
            await e.configure(keys: nil, transports: [])
            await e.stop()
        }
    }
}

/// The real engine behind the `DeviceEngine` seam.
@MainActor
public final class EngineAdapter: DeviceEngine {
    public let holder: EngineHolder
    public init(_ holder: EngineHolder) { self.holder = holder }
    public func currentState() async throws -> State { try await holder.get().state }
    public func currentDevice() async throws -> String { try await holder.get().device }
    @discardableResult
    public func write(_ ops: [Op]) async throws -> [Change] { try await holder.get().write(ops) }
    @discardableResult
    public func merge(_ changes: [Change]) async throws -> [Change] { try await holder.get().merge(stamped: changes) }
}

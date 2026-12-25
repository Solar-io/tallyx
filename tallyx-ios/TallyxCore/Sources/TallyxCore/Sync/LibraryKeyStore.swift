import Foundation
import Security

/// Where a library's secret lives (D_DESIGN 4.8): the library key K and this install's device id, one pair per
/// library. K is never written to `UserDefaults`, logs, backups or URLs.
public protocol LibraryKeyStore: AnyObject {
    func key(for libraryId: String) -> Data?
    func setKey(_ key: Data, for libraryId: String) throws
    func removeKey(for libraryId: String)
    func deviceId(for libraryId: String) -> String?
    func setDeviceId(_ id: String, for libraryId: String) throws
    func removeAll(for libraryId: String)
    /// The emailed-code token (encoded with the relay that issued it).
    func gate(for libraryId: String) -> Data?
    func setGate(_ data: Data?, for libraryId: String) throws
}

public enum LibraryKeyStoreError: Error, Equatable {
    case keychain(OSStatus)
}

/// The Keychain: `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` and not synchronizable, so neither an
/// iCloud Keychain nor a device backup carries K to another phone.
public final class KeychainLibraryKeyStore: LibraryKeyStore {
    private let service: String
    public init(service: String = "io.tallyx.app.devsync") { self.service = service }

    private func base(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account,
         kSecAttrSynchronizable as String: kCFBooleanFalse as Any]
    }

    private func read(_ account: String) -> Data? {
        var q = base(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }

    private func write(_ data: Data, _ account: String) throws {
        let q = base(account)
        let update: [String: Any] = [kSecValueData as String: data]
        var status = SecItemUpdate(q as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var add = q
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(add as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw LibraryKeyStoreError.keychain(status) }
    }

    private func delete(_ account: String) { SecItemDelete(base(account) as CFDictionary) }

    public func key(for libraryId: String) -> Data? { read(libraryId + ".K") }
    public func setKey(_ key: Data, for libraryId: String) throws { try write(key, libraryId + ".K") }
    public func removeKey(for libraryId: String) { delete(libraryId + ".K") }
    public func deviceId(for libraryId: String) -> String? { read(libraryId + ".device").flatMap { String(data: $0, encoding: .utf8) } }
    public func setDeviceId(_ id: String, for libraryId: String) throws { try write(Data(id.utf8), libraryId + ".device") }
    public func removeAll(for libraryId: String) { delete(libraryId + ".K"); delete(libraryId + ".device"); delete(libraryId + ".gate") }
    public func gate(for libraryId: String) -> Data? { read(libraryId + ".gate") }
    public func setGate(_ data: Data?, for libraryId: String) throws {
        if let data { try write(data, libraryId + ".gate") } else { delete(libraryId + ".gate") }
    }
}

/// Tests and previews.
public final class MemoryLibraryKeyStore: LibraryKeyStore {
    public private(set) var keys: [String: Data] = [:]
    public private(set) var devices: [String: String] = [:]
    /// Tests: make the next `setKey` throw (a failed Keychain write during rotation).
    public var failSetKey = false
    public init() {}
    public func key(for libraryId: String) -> Data? { keys[libraryId] }
    public func setKey(_ key: Data, for libraryId: String) throws {
        if failSetKey { throw LibraryKeyStoreError.keychain(errSecIO) }
        keys[libraryId] = key
    }
    public func removeKey(for libraryId: String) { keys[libraryId] = nil }
    public func deviceId(for libraryId: String) -> String? { devices[libraryId] }
    public func setDeviceId(_ id: String, for libraryId: String) throws { devices[libraryId] = id }
    public func removeAll(for libraryId: String) { keys[libraryId] = nil; devices[libraryId] = nil; gates[libraryId] = nil }
    public private(set) var gates: [String: Data] = [:]
    public func gate(for libraryId: String) -> Data? { gates[libraryId] }
    public func setGate(_ data: Data?, for libraryId: String) throws { gates[libraryId] = data }
}

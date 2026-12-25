import Foundation
import Security

// MARK: - Keychain Helper

public final class KeychainHelper: Sendable {
    public static let standard = KeychainHelper()

    private let service = "io.tallyx.app"

    private init() {}

    // MARK: - Keys

    private enum Keys {
        static let accessToken = "accessToken"
        static let refreshToken = "refreshToken"
        static let expiresAt = "expiresAt"
    }

    // MARK: - Token Storage

    public func storeTokens(accessToken: String, refreshToken: String, expiresAt: Date) {
        set(accessToken, forKey: Keys.accessToken)
        set(refreshToken, forKey: Keys.refreshToken)
        set(String(expiresAt.timeIntervalSince1970), forKey: Keys.expiresAt)
    }

    public func getAccessToken() -> String? {
        get(Keys.accessToken)
    }

    public func getRefreshToken() -> String? {
        get(Keys.refreshToken)
    }

    public func getExpiresAt() -> Date? {
        guard let timestamp = get(Keys.expiresAt),
              let interval = TimeInterval(timestamp) else {
            return nil
        }
        return Date(timeIntervalSince1970: interval)
    }

    public func clearTokens() {
        delete(Keys.accessToken)
        delete(Keys.refreshToken)
        delete(Keys.expiresAt)
    }

    // MARK: - Generic Keychain Operations

    public func set(_ value: String, forKey key: String) {
        guard let data = value.data(using: .utf8) else { return }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]

        // Delete existing item first
        SecItemDelete(query as CFDictionary)

        // Add new item
        var newQuery = query
        newQuery[kSecValueData as String] = data
        newQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

        SecItemAdd(newQuery as CFDictionary, nil)
    }

    public func get(_ key: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)

        guard status == errSecSuccess,
              let data = result as? Data,
              let string = String(data: data, encoding: .utf8) else {
            return nil
        }

        return string
    }

    public func delete(_ key: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]

        SecItemDelete(query as CFDictionary)
    }
}

import Foundation

// MARK: - User Model

public struct User: Codable, Sendable, Identifiable {
    public let id: String
    public let email: String
    public let name: String?

    public init(id: String, email: String, name: String? = nil) {
        self.id = id
        self.email = email
        self.name = name
    }
}

// MARK: - Session

public struct Session: Sendable {
    public let userId: String
    public let email: String
    public let accessToken: String
    public let refreshToken: String
    public let expiresAt: Date

    public var isExpired: Bool {
        Date() >= expiresAt
    }

    public var needsRefresh: Bool {
        // Refresh if less than 5 minutes remaining
        Date().addingTimeInterval(300) >= expiresAt
    }

    public init(
        userId: String,
        email: String,
        accessToken: String,
        refreshToken: String,
        expiresAt: Date
    ) {
        self.userId = userId
        self.email = email
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        self.expiresAt = expiresAt
    }
}

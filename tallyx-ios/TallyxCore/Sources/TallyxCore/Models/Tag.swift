import Foundation
import SwiftData

// MARK: - Tag Entity (SwiftData)

@Model
public final class TagEntity {
    @Attribute(.unique) public var id: String
    public var name: String
    public var color: String?
    public var createdAt: Date
    public var updatedAt: Date

    // Relationships
    @Relationship public var tasks: [TaskEntity]

    // Sync metadata - stored as String for SwiftData predicate compatibility
    public var syncStatusRaw: String
    public var lastSyncedAt: Date?

    @Transient
    public var syncStatus: SyncStatus {
        get { SyncStatus(rawValue: syncStatusRaw) ?? .synced }
        set { syncStatusRaw = newValue.rawValue }
    }

    public init(
        id: String = UUID().uuidString,
        name: String,
        color: String? = nil,
        tasks: [TaskEntity] = [],
        syncStatus: SyncStatus = .pendingCreate,
        createdAt: Date = Date(),
        updatedAt: Date = Date()
    ) {
        self.id = id
        self.name = name
        self.color = color
        self.tasks = tasks
        self.syncStatusRaw = syncStatus.rawValue
        self.lastSyncedAt = nil
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

// MARK: - Tag DTO (API Response)

public struct TagDTO: Codable, Sendable {
    public let id: String
    public let name: String
    public let color: String?
    public let userId: String
    public let createdAt: AnyCodable  // Can be timestamp int or ISO string
    public let updatedAt: AnyCodable?  // Tags might not have updatedAt

    // Computed from API
    public let taskCount: Int?
}

// MARK: - Tag List Response (API wrapper)

public struct TagListResponse: Codable, Sendable {
    public let tags: [TagDTO]
}

// MARK: - Tag Create/Update DTOs

public struct TagCreateDTO: Codable, Sendable {
    public let name: String
    public let color: String?

    public init(name: String, color: String? = nil) {
        self.name = name
        self.color = color
    }
}

public struct TagUpdateDTO: Codable, Sendable {
    public let name: String?
    public let color: String?

    public init(name: String? = nil, color: String? = nil) {
        self.name = name
        self.color = color
    }
}

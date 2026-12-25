import Foundation
import SwiftData

// MARK: - Category Entity (SwiftData)

@Model
public final class CategoryEntity {
    @Attribute(.unique) public var id: String
    public var name: String
    public var color: String?
    public var icon: String?
    public var sortOrder: Double
    public var parentId: String?
    public var createdAt: Date
    public var updatedAt: Date

    // Relationships
    @Relationship(deleteRule: .nullify) public var tasks: [TaskEntity]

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
        icon: String? = nil,
        sortOrder: Double = 0,
        parentId: String? = nil,
        tasks: [TaskEntity] = [],
        syncStatus: SyncStatus = .pendingCreate,
        createdAt: Date = Date(),
        updatedAt: Date = Date()
    ) {
        self.id = id
        self.name = name
        self.color = color
        self.icon = icon
        self.sortOrder = sortOrder
        self.parentId = parentId
        self.tasks = tasks
        self.syncStatusRaw = syncStatus.rawValue
        self.lastSyncedAt = nil
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

// MARK: - Category DTO (API Response)

public struct CategoryDTO: Codable, Sendable {
    public let id: String
    public let name: String
    public let color: String?
    public let icon: String?
    public let sortOrder: Double
    public let parentId: String?
    public let userId: String
    public let createdAt: AnyCodable  // Can be timestamp int or ISO string
    public let updatedAt: AnyCodable  // Can be timestamp int or ISO string

    // Additional fields from API
    public let depth: Int?
    public let path: String?

    // Computed from API
    public let taskCount: Int?
    public let children: [CategoryDTO]?
}

// MARK: - Category List Response (API wrapper)

public struct CategoryListResponse: Codable, Sendable {
    public let categories: [CategoryDTO]
    public let flat: [CategoryDTO]
}

// MARK: - Category Create/Update DTOs

public struct CategoryCreateDTO: Codable, Sendable {
    public let name: String
    public let color: String?
    public let icon: String?
    public let parentId: String?

    public init(
        name: String,
        color: String? = nil,
        icon: String? = nil,
        parentId: String? = nil
    ) {
        self.name = name
        self.color = color
        self.icon = icon
        self.parentId = parentId
    }
}

public struct CategoryUpdateDTO: Codable, Sendable {
    public let name: String?
    public let color: String?
    public let icon: String?
    public let parentId: String?
    public let sortOrder: Double?

    public init(
        name: String? = nil,
        color: String? = nil,
        icon: String? = nil,
        parentId: String? = nil,
        sortOrder: Double? = nil
    ) {
        self.name = name
        self.color = color
        self.icon = icon
        self.parentId = parentId
        self.sortOrder = sortOrder
    }
}

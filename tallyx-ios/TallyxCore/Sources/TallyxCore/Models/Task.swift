import Foundation
import SwiftData

// MARK: - Priority Enum

public enum Priority: String, Codable, CaseIterable, Sendable {
    case high
    case medium
    case low
    case none

    public var displayName: String {
        switch self {
        case .high: return "High"
        case .medium: return "Medium"
        case .low: return "Low"
        case .none: return "None"
        }
    }

    public var sortOrder: Int {
        switch self {
        case .high: return 0
        case .medium: return 1
        case .low: return 2
        case .none: return 3
        }
    }
}

// MARK: - Difficulty Enum

public enum Difficulty: String, Codable, CaseIterable, Sendable {
    case easy
    case medium
    case hard

    public var displayName: String {
        switch self {
        case .easy: return "Easy"
        case .medium: return "Medium"
        case .hard: return "Hard"
        }
    }
}

// MARK: - Sync Status

public enum SyncStatus: String, Codable, Sendable {
    case synced
    case pendingCreate
    case pendingUpdate
    case pendingDelete
    case conflict

    public static let syncedValue = "synced"
    public static let pendingCreateValue = "pendingCreate"
    public static let pendingUpdateValue = "pendingUpdate"
    public static let pendingDeleteValue = "pendingDelete"
    public static let conflictValue = "conflict"
}

// MARK: - Task Entity (SwiftData)

@Model
public final class TaskEntity {
    @Attribute(.unique) public var id: String
    public var title: String
    public var notes: String?
    public var dueDate: Date?
    public var dueTime: String?
    public var reminderAt: Date?
    public var duration: Int?
    public var priority: Priority
    public var difficulty: Difficulty?
    public var isImportant: Bool
    public var isCompleted: Bool
    public var completedAt: Date?
    public var isArchived: Bool
    public var archivedAt: Date?
    public var sortOrder: Double
    public var parentTaskId: String?
    /// The repeat rule, as the JSON text the web app stores; read it through `repeatPattern`. Added after
    /// 1.0.2 (4): `SwiftDataDevsyncStore.load` fills it in for a library an older build wrote. In server mode
    /// nil also means "not known yet" and the text `null` is a rule switched off here (`EntityWriter`).
    public var recurrence: String? = nil
    public var createdAt: Date
    public var updatedAt: Date

    // Relationships
    @Relationship(inverse: \CategoryEntity.tasks) public var category: CategoryEntity?
    @Relationship(inverse: \TagEntity.tasks) public var tags: [TagEntity]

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
        title: String,
        notes: String? = nil,
        dueDate: Date? = nil,
        dueTime: String? = nil,
        reminderAt: Date? = nil,
        duration: Int? = nil,
        priority: Priority = .none,
        difficulty: Difficulty? = nil,
        isImportant: Bool = false,
        isCompleted: Bool = false,
        completedAt: Date? = nil,
        isArchived: Bool = false,
        archivedAt: Date? = nil,
        sortOrder: Double = 0,
        parentTaskId: String? = nil,
        category: CategoryEntity? = nil,
        tags: [TagEntity] = [],
        syncStatus: SyncStatus = .pendingCreate,
        createdAt: Date = Date(),
        updatedAt: Date = Date()
    ) {
        self.id = id
        self.title = title
        self.notes = notes
        self.dueDate = dueDate
        self.dueTime = dueTime
        self.reminderAt = reminderAt
        self.duration = duration
        self.priority = priority
        self.difficulty = difficulty
        self.isImportant = isImportant
        self.isCompleted = isCompleted
        self.completedAt = completedAt
        self.isArchived = isArchived
        self.archivedAt = archivedAt
        self.sortOrder = sortOrder
        self.parentTaskId = parentTaskId
        self.category = category
        self.tags = tags
        self.syncStatusRaw = syncStatus.rawValue
        self.lastSyncedAt = nil
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

// MARK: - Task DTO (API Response)

public struct TaskDTO: Codable, Sendable {
    public let id: String
    public let title: String
    public let notes: AnyCodable?  // Can be null, string, or JSON object
    public let dueDate: String?
    public let dueTime: String?
    public let reminderAt: AnyCodable?  // Can be timestamp int or ISO string
    public let duration: Int?
    public let priority: String
    public let difficulty: String?
    public let isImportant: Bool
    public let isCompleted: Bool
    public let completedAt: AnyCodable?  // Can be timestamp int or ISO string
    public let isArchived: Bool
    public let archivedAt: AnyCodable?  // Can be timestamp int or ISO string
    public let sortOrder: Double
    public let parentTaskId: String?
    public let categoryId: String?
    public let userId: String
    public let createdAt: AnyCodable  // Can be timestamp int or ISO string
    public let updatedAt: AnyCodable  // Can be timestamp int or ISO string

    // Relations (optional in responses)
    public let category: CategoryDTO?
    public let tags: [TagDTO]?
    public let attachments: [AttachmentDTO]?

    public let recurrence: AnyCodable?
    // Additional fields from API that we can ignore
    public let subtaskSettings: AnyCodable?
}

// MARK: - Attachment DTO

public struct AttachmentDTO: Codable, Sendable {
    public let id: String
    public let taskId: String
    public let filename: String
    public let mimeType: String
    public let size: Int
    public let url: String?
    public let createdAt: AnyCodable
}

// MARK: - AnyCodable for flexible JSON handling

public struct AnyCodable: Codable, Sendable {
    public let value: Any

    public init(_ value: Any) {
        self.value = value
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()

        if container.decodeNil() {
            self.value = NSNull()
        } else if let bool = try? container.decode(Bool.self) {
            self.value = bool
        } else if let int = try? container.decode(Int.self) {
            self.value = int
        } else if let double = try? container.decode(Double.self) {
            self.value = double
        } else if let string = try? container.decode(String.self) {
            self.value = string
        } else if let array = try? container.decode([AnyCodable].self) {
            self.value = array.map { $0.value }
        } else if let dict = try? container.decode([String: AnyCodable].self) {
            self.value = dict.mapValues { $0.value }
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Cannot decode value")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()

        if value is NSNull {
            try container.encodeNil()
        } else if let bool = value as? Bool {
            try container.encode(bool)
        } else if let int = value as? Int {
            try container.encode(int)
        } else if let double = value as? Double {
            try container.encode(double)
        } else if let string = value as? String {
            try container.encode(string)
        } else if let array = value as? [Any] {
            try container.encode(array.map { AnyCodable($0) })
        } else if let dict = value as? [String: Any] {
            try container.encode(dict.mapValues { AnyCodable($0) })
        } else {
            throw EncodingError.invalidValue(value, EncodingError.Context(codingPath: encoder.codingPath, debugDescription: "Cannot encode value"))
        }
    }

    // Helper to get string value
    public var stringValue: String? {
        if let str = value as? String { return str }
        if let int = value as? Int { return ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(int))) }
        return nil
    }

    // Helper to get int value
    public var intValue: Int? {
        value as? Int
    }

    /// From and to JSON text, for a field stored as such (`TaskEntity.recurrence`).
    public init?(jsonText: String) {
        guard let v = try? JSONDecoder().decode(AnyCodable.self, from: Data(jsonText.utf8)) else { return nil }
        self = v
    }

    public var jsonText: String? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return (try? encoder.encode(self)).flatMap { String(data: $0, encoding: .utf8) }
    }
}

// MARK: - Task List Response (API wrapper)

public struct TaskListResponse: Codable, Sendable {
    public let tasks: [TaskDTO]
    public let pagination: PaginationInfo

    public struct PaginationInfo: Codable, Sendable {
        public let total: Int
        public let limit: Int
        public let offset: Int
        public let hasMore: Bool
    }
}

// MARK: - Single Task Response (API wrapper for create/update)

public struct TaskResponse: Codable, Sendable {
    public let task: TaskDTO
}

// MARK: - Task Create/Update DTOs

public struct TaskCreateDTO: Codable, Sendable {
    public let title: String
    public let notes: String?
    public let dueDate: String?
    public let dueTime: String?
    public let reminderAt: String?
    public let duration: Int?
    public let priority: String?
    public let difficulty: String?
    public let isImportant: Bool?
    public let categoryId: String?
    public let parentTaskId: String?
    public let tagIds: [String]?
    public let recurrence: AnyCodable?

    public init(
        title: String,
        notes: String? = nil,
        dueDate: String? = nil,
        dueTime: String? = nil,
        reminderAt: String? = nil,
        duration: Int? = nil,
        priority: String? = nil,
        difficulty: String? = nil,
        isImportant: Bool? = nil,
        categoryId: String? = nil,
        parentTaskId: String? = nil,
        tagIds: [String]? = nil,
        recurrence: AnyCodable? = nil
    ) {
        self.title = title
        self.notes = notes
        self.dueDate = dueDate
        self.dueTime = dueTime
        self.reminderAt = reminderAt
        self.duration = duration
        self.priority = priority
        self.difficulty = difficulty
        self.isImportant = isImportant
        self.categoryId = categoryId
        self.parentTaskId = parentTaskId
        self.tagIds = tagIds
        self.recurrence = recurrence
    }
}

public struct TaskUpdateDTO: Codable, Sendable {
    public let title: String?
    public let notes: String?
    public let dueDate: String?
    public let dueTime: String?
    public let reminderAt: String?
    public let duration: Int?
    public let priority: String?
    public let difficulty: String?
    public let isImportant: Bool?
    public let isCompleted: Bool?
    public let isArchived: Bool?
    public let categoryId: String?
    public let parentTaskId: String?
    public let sortOrder: Double?
    /// Left out when nil; an `AnyCodable` holding null switches the repeat off.
    public let recurrence: AnyCodable?

    public init(
        title: String? = nil,
        notes: String? = nil,
        dueDate: String? = nil,
        dueTime: String? = nil,
        reminderAt: String? = nil,
        duration: Int? = nil,
        priority: String? = nil,
        difficulty: String? = nil,
        isImportant: Bool? = nil,
        isCompleted: Bool? = nil,
        isArchived: Bool? = nil,
        categoryId: String? = nil,
        parentTaskId: String? = nil,
        sortOrder: Double? = nil,
        recurrence: AnyCodable? = nil
    ) {
        self.title = title
        self.notes = notes
        self.dueDate = dueDate
        self.dueTime = dueTime
        self.reminderAt = reminderAt
        self.duration = duration
        self.priority = priority
        self.difficulty = difficulty
        self.isImportant = isImportant
        self.isCompleted = isCompleted
        self.isArchived = isArchived
        self.categoryId = categoryId
        self.parentTaskId = parentTaskId
        self.sortOrder = sortOrder
        self.recurrence = recurrence
    }
}

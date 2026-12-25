import Foundation

// MARK: - API Error

public enum APIError: Error, LocalizedError, Sendable, Equatable {
    case networkUnavailable
    case unauthorized
    case forbidden
    case notFound
    case validation([String: [String]])
    case rateLimited
    case server(Int)
    case decodingFailed(String)
    case invalidResponse
    case timeout
    case unknown(String)

    public var errorDescription: String? {
        switch self {
        case .networkUnavailable:
            return "No internet connection. Changes will sync when you're back online."
        case .unauthorized:
            return "Your session has expired. Please log in again."
        case .forbidden:
            return "You don't have permission to perform this action."
        case .notFound:
            return "The requested item was not found."
        case .validation(let errors):
            return errors.values.flatMap { $0 }.joined(separator: "\n")
        case .rateLimited:
            return "Too many requests. Please wait a moment."
        case .server(let code):
            return "Server error (\(code)). Please try again later."
        case .decodingFailed(let message):
            return "Failed to parse response: \(message)"
        case .invalidResponse:
            return "Invalid response from server."
        case .timeout:
            return "Request timed out. Please try again."
        case .unknown(let message):
            return message
        }
    }

    public var isRetryable: Bool {
        switch self {
        case .networkUnavailable, .timeout, .rateLimited:
            return true
        case .server(let code):
            return code >= 500
        default:
            return false
        }
    }
}

// MARK: - Validation Error Response

public struct ValidationErrorResponse: Codable, Sendable {
    public let error: String?
    public let details: [String: [String]]?

    public init(error: String? = nil, details: [String: [String]]? = nil) {
        self.error = error
        self.details = details
    }
}

// MARK: - API Response Wrapper

public struct APIResponse<T: Codable & Sendable>: Codable, Sendable {
    public let data: T?
    public let error: String?
    public let message: String?

    public init(data: T? = nil, error: String? = nil, message: String? = nil) {
        self.data = data
        self.error = error
        self.message = message
    }
}

// MARK: - Paginated Response

public struct PaginatedResponse<T: Codable & Sendable>: Codable, Sendable {
    public let items: [T]
    public let total: Int
    public let limit: Int
    public let offset: Int

    public var hasMore: Bool {
        offset + items.count < total
    }

    public init(items: [T], total: Int, limit: Int, offset: Int) {
        self.items = items
        self.total = total
        self.limit = limit
        self.offset = offset
    }
}

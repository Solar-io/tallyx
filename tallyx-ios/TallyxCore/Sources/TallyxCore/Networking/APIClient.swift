import Foundation

// MARK: - HTTP Method

public enum HTTPMethod: String, Sendable {
    case GET
    case POST
    case PUT
    case PATCH
    case DELETE
}

// MARK: - API Configuration
//
// The Development and Production base URLs come from the build configuration
// (see Configuration.developmentServerURL / productionServerURL).

public struct APIConfiguration: Sendable {
    public let baseURL: URL
    public let timeout: TimeInterval

    public static var development: APIConfiguration {
        APIConfiguration(baseURL: Configuration.developmentServerURL.appendingPathComponent("api"), timeout: 30)
    }

    public static var production: APIConfiguration {
        APIConfiguration(baseURL: Configuration.productionServerURL.appendingPathComponent("api"), timeout: 30)
    }

    public init(baseURL: URL, timeout: TimeInterval = 30) {
        self.baseURL = baseURL
        self.timeout = timeout
    }
}

// MARK: - API Client

public actor APIClient {
    private let configuration: APIConfiguration
    private let session: URLSession
    private let decoder: JSONDecoder
    private let encoder: JSONEncoder
    private var accessToken: String?

    public init(configuration: APIConfiguration = .development) {
        self.configuration = configuration

        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = configuration.timeout
        config.waitsForConnectivity = false
        self.session = URLSession(configuration: config)

        self.decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase

        // NOTE: Do NOT use .convertToSnakeCase for encoder!
        // The server expects camelCase keys (categoryId, dueDate, etc.)
        self.encoder = JSONEncoder()
    }

    // MARK: - Token Management

    public func setAccessToken(_ token: String?) {
        self.accessToken = token
        print("[APIClient] setAccessToken called - token \(token != nil ? "SET (\(token!.prefix(20))...)" : "CLEARED")")
    }

    public func getAccessToken() -> String? {
        return accessToken
    }

    // MARK: - Request Building

    private func buildRequest(
        path: String,
        method: HTTPMethod,
        queryItems: [URLQueryItem]? = nil,
        body: (any Encodable)? = nil
    ) throws -> URLRequest {
        var components = URLComponents(url: configuration.baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: true)!

        if let queryItems = queryItems, !queryItems.isEmpty {
            components.queryItems = queryItems
        }

        guard let url = components.url else {
            throw APIError.invalidResponse
        }

        var request = URLRequest(url: url)
        request.httpMethod = method.rawValue
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")

        // Identify this client to the server so completions arriving from the
        // offline sync queue are distinguishable in the recurrence log from the
        // web UI, the reminder toast and the MCP server. All four previously
        // logged `via=unknown`, which made it impossible to say which surface
        // was failing to spawn successors.
        request.setValue("ios", forHTTPHeaderField: "X-Tallyx-Via")

        if let token = accessToken {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        if let body = body {
            request.httpBody = try encoder.encode(body)
        }

        return request
    }

    // MARK: - Request Execution

    public func request<T: Decodable & Sendable>(
        path: String,
        method: HTTPMethod = .GET,
        queryItems: [URLQueryItem]? = nil,
        body: (any Encodable & Sendable)? = nil
    ) async throws -> T {
        let request = try buildRequest(path: path, method: method, queryItems: queryItems, body: body)

        // DEBUG: Log outgoing request
        print("=== APIClient REQUEST ===")
        print("URL: \(request.url?.absoluteString ?? "nil")")
        print("Method: \(request.httpMethod ?? "nil")")
        print("Headers: \(request.allHTTPHeaderFields ?? [:])")
        if let bodyData = request.httpBody, let str = String(data: bodyData, encoding: .utf8) {
            print("Body: \(str.prefix(500))")
        }
        print("Has Authorization: \(request.allHTTPHeaderFields?["Authorization"] != nil)")
        print("=========================")

        let (data, response) = try await session.data(for: request)

        // DEBUG: Log response
        let httpStatus = (response as? HTTPURLResponse)?.statusCode ?? 0
        print("=== APIClient RESPONSE ===")
        print("Status: \(httpStatus)")
        if let json = String(data: data, encoding: .utf8) {
            print("Body: \(json.prefix(1000))")
        }
        print("==========================")

        guard let httpResponse = response as? HTTPURLResponse else {
            throw APIError.invalidResponse
        }

        switch httpResponse.statusCode {
        case 200...299:
            do {
                return try decoder.decode(T.self, from: data)
            } catch {
                print("[APIClient] Decoding failed for \(T.self)")
                print("[APIClient] Error: \(error)")
                if let jsonString = String(data: data, encoding: .utf8) {
                    print("[APIClient] Response data: \(jsonString.prefix(500))")
                }
                throw APIError.decodingFailed(error.localizedDescription)
            }

        case 401:
            throw APIError.unauthorized

        case 403:
            throw APIError.forbidden

        case 404:
            throw APIError.notFound

        case 400, 422:
            if let validationError = try? decoder.decode(ValidationErrorResponse.self, from: data) {
                throw APIError.validation(validationError.details ?? [:])
            }
            throw APIError.validation([:])

        case 429:
            throw APIError.rateLimited

        default:
            throw APIError.server(httpResponse.statusCode)
        }
    }

    // MARK: - Convenience Methods

    public func get<T: Decodable & Sendable>(
        _ path: String,
        queryItems: [URLQueryItem]? = nil
    ) async throws -> T {
        try await request(path: path, method: .GET, queryItems: queryItems)
    }

    public func post<T: Decodable & Sendable>(
        _ path: String,
        body: any Encodable & Sendable
    ) async throws -> T {
        try await request(path: path, method: .POST, body: body)
    }

    public func patch<T: Decodable & Sendable>(
        _ path: String,
        body: any Encodable & Sendable
    ) async throws -> T {
        try await request(path: path, method: .PATCH, body: body)
    }

    public func delete<T: Decodable & Sendable>(_ path: String) async throws -> T {
        try await request(path: path, method: .DELETE)
    }

    // For endpoints that return no content
    public func deleteNoContent(_ path: String) async throws {
        let request = try buildRequest(path: path, method: .DELETE)
        let (_, response) = try await session.data(for: request)

        guard let httpResponse = response as? HTTPURLResponse else {
            throw APIError.invalidResponse
        }

        guard (200...299).contains(httpResponse.statusCode) else {
            if httpResponse.statusCode == 401 {
                throw APIError.unauthorized
            }
            throw APIError.server(httpResponse.statusCode)
        }
    }
}

// MARK: - Retry Handler

public actor RetryHandler {
    private let maxRetries: Int
    private let baseDelay: TimeInterval

    public init(maxRetries: Int = 3, baseDelay: TimeInterval = 1.0) {
        self.maxRetries = maxRetries
        self.baseDelay = baseDelay
    }

    public func withRetry<T: Sendable>(
        operation: @Sendable () async throws -> T
    ) async throws -> T {
        var lastError: Error?

        for attempt in 0..<maxRetries {
            do {
                return try await operation()
            } catch let error as APIError {
                lastError = error

                guard error.isRetryable else {
                    throw error
                }

                let delay = baseDelay * pow(2, Double(attempt))
                try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            }
        }

        throw lastError ?? APIError.unknown("Max retries exceeded")
    }
}

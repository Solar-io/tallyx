// Just enough HTTP/1.1 for the relay API (spec 8.12): Content-Length framed requests, keep-alive or close.
import Foundation

public struct HTTPHead {
    public var method: String
    /// The raw request target, e.g. `/v1/m/X/e?after=a&limit=2`.
    public var target: String
    public var version: String
    /// Header names lower-cased; repeated headers are joined with ", ".
    public var headers: [String: String]
    public var contentLength: Int
    public var keepAlive: Bool
    public var expectContinue: Bool
    /// The peer's address as text; the rate limiter hashes it and nothing stores it.
    public var remote: String

    public init(method: String, target: String, version: String = "HTTP/1.1", headers: [String: String] = [:],
                contentLength: Int = 0, keepAlive: Bool = true, expectContinue: Bool = false, remote: String = "") {
        self.method = method
        self.target = target
        self.version = version
        self.headers = headers
        self.contentLength = contentLength
        self.keepAlive = keepAlive
        self.expectContinue = expectContinue
        self.remote = remote
    }
}

public struct HTTPResponse {
    public var status: Int
    public var headers: [(String, String)]
    public var body: Data

    public init(status: Int, headers: [(String, String)] = [], body: Data = Data()) {
        self.status = status
        self.headers = headers
        self.body = body
    }

    public func header(_ name: String) -> String? {
        headers.first { $0.0.lowercased() == name.lowercased() }?.1
    }
    public var text: String { String(decoding: body, as: UTF8.self) }

    static let reasons: [Int: String] = [
        100: "Continue", 200: "OK", 201: "Created", 204: "No Content", 400: "Bad Request", 401: "Unauthorized",
        403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 413: "Payload Too Large",
        429: "Too Many Requests", 431: "Request Header Fields Too Large", 500: "Internal Server Error",
        503: "Service Unavailable", 507: "Insufficient Storage",
    ]

    /// The wire form. Content-Length and Connection are the transport's, so they are added here (204 has no length).
    public func serialized(keepAlive: Bool) -> Data {
        var s = "HTTP/1.1 \(status) \(HTTPResponse.reasons[status] ?? "Status")\r\n"
        for (k, v) in headers { s += "\(k): \(v)\r\n" }
        if status != 204 { s += "Content-Length: \(body.count)\r\n" }
        s += "Connection: \(keepAlive ? "keep-alive" : "close")\r\n\r\n"
        var d = Data(s.utf8)
        d.append(body)
        return d
    }
}

public enum HTTPParseResult {
    /// More bytes are needed.
    case needMore
    /// A complete request head. The caller then calls `continueBody(keep:)`.
    case head(HTTPHead)
    /// The whole body, after `continueBody(keep: true)`.
    case body(Data)
    /// The body has been read and thrown away, after `continueBody(keep: false)`.
    case bodyDiscarded
    /// Malformed framing: answer `status`, then close.
    case error(status: Int, message: String)
}

/// Incremental request parser. Feed bytes, call `next()` until `.needMore`.
/// Flow per request: `.head` -> `continueBody(keep:)` -> `.body` or `.bodyDiscarded`.
public final class HTTPRequestParser {
    public static let maxHeadBytes = 16384
    public static let maxHeaders = 100
    /// A rejected request's body is read and dropped up to this many bytes; past that the connection must close.
    public static let maxDiscardBytes = 64 * 1024 * 1024

    private enum State { case head, deciding(HTTPHead), body(HTTPHead, keep: Bool, remaining: Int), failed }
    private var buf = [UInt8]()
    private var scanFrom = 0
    private var state = State.head
    private var bodyBuf = [UInt8]()
    private let remote: String

    public init(remote: String = "") { self.remote = remote }

    public func feed(_ data: Data) { buf.append(contentsOf: data) }
    public func feed(_ bytes: [UInt8]) { buf.append(contentsOf: bytes) }

    /// Bytes buffered but not yet consumed (pipelined data).
    public var bufferedCount: Int { buf.count }

    public func continueBody(keep: Bool) {
        if case .deciding(let h) = state { state = .body(h, keep: keep, remaining: h.contentLength) }
    }

    public func next() -> HTTPParseResult {
        switch state {
        case .failed: return .error(status: 400, message: "failed")
        case .deciding: return .needMore
        case .head: return parseHead()
        case .body(let h, let keep, let remaining):
            if !keep && remaining > HTTPRequestParser.maxDiscardBytes {
                state = .failed
                return .error(status: 413, message: "body too large to drain")
            }
            let take = min(remaining, buf.count)
            if keep { bodyBuf.append(contentsOf: buf[0..<take]) }
            buf.removeFirst(take)
            let left = remaining - take
            if left > 0 {
                state = .body(h, keep: keep, remaining: left)
                return .needMore
            }
            state = .head
            scanFrom = 0
            if keep {
                let d = Data(bodyBuf)
                bodyBuf = []
                return .body(d)
            }
            return .bodyDiscarded
        }
    }

    private func fail(_ status: Int, _ msg: String) -> HTTPParseResult {
        state = .failed
        return .error(status: status, message: msg)
    }

    private func parseHead() -> HTTPParseResult {
        // Find CRLF CRLF.
        var end = -1
        var i = max(0, scanFrom - 3)
        while i + 3 < buf.count {
            if buf[i] == 13, buf[i + 1] == 10, buf[i + 2] == 13, buf[i + 3] == 10 { end = i; break }
            i += 1
        }
        if end < 0 {
            scanFrom = buf.count
            if buf.count > HTTPRequestParser.maxHeadBytes { return fail(431, "head too large") }
            return .needMore
        }
        if end + 4 > HTTPRequestParser.maxHeadBytes { return fail(431, "head too large") }
        let headBytes = Array(buf[0..<end])
        buf.removeFirst(end + 4)
        scanFrom = 0

        // Split lines on CRLF; a bare CR or LF inside a line is malformed.
        var lines = [[UInt8]]()
        var cur = [UInt8]()
        var j = 0
        while j < headBytes.count {
            let c = headBytes[j]
            if c == 13 {
                guard j + 1 < headBytes.count, headBytes[j + 1] == 10 else { return fail(400, "bare CR") }
                lines.append(cur)
                cur = []
                j += 2
                continue
            }
            if c == 10 || c == 0 { return fail(400, "bare LF or NUL") }
            cur.append(c)
            j += 1
        }
        lines.append(cur)

        // Request line: METHOD SP target SP HTTP/1.x
        let parts = lines[0].split(separator: 0x20, omittingEmptySubsequences: false)
        guard parts.count == 3 else { return fail(400, "request line") }
        let method = String(decoding: parts[0], as: UTF8.self)
        let target = String(decoding: parts[1], as: UTF8.self)
        let version = String(decoding: parts[2], as: UTF8.self)
        guard !method.isEmpty, method.utf8.allSatisfy({ ($0 >= 65 && $0 <= 90) }) else { return fail(400, "method") }
        guard target.hasPrefix("/"), target.utf8.allSatisfy({ $0 > 0x20 && $0 != 0x7f }) else { return fail(400, "target") }
        guard version == "HTTP/1.1" || version == "HTTP/1.0" else { return fail(400, "version") }

        var headers = [String: String]()
        var count = 0
        for line in lines.dropFirst() {
            count += 1
            if count > HTTPRequestParser.maxHeaders { return fail(431, "too many headers") }
            guard let colon = line.firstIndex(of: 0x3a), colon > 0 else { return fail(400, "header line") }
            let nameBytes = line[0..<colon]
            // token chars only: no spaces (this also rejects obs-fold and "name :" forms).
            let tokenOK = nameBytes.allSatisfy { c in
                (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || "!#$%&'*+-.^_`|~".utf8.contains(c)
            }
            guard tokenOK else { return fail(400, "header name") }
            var v = Array(line[(colon + 1)...])
            while let f = v.first, f == 0x20 || f == 0x09 { v.removeFirst() }
            while let l = v.last, l == 0x20 || l == 0x09 { v.removeLast() }
            let name = String(decoding: nameBytes, as: UTF8.self).lowercased()
            let value = String(decoding: v, as: UTF8.self)
            if let old = headers[name] {
                headers[name] = name == "content-length" ? (old == value ? old : "\u{0}conflict") : old + ", " + value
            } else {
                headers[name] = value
            }
        }

        if headers["transfer-encoding"] != nil { return fail(400, "transfer-encoding is not supported") }
        var length = 0
        if let cl = headers["content-length"] {
            guard !cl.isEmpty, cl.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }), cl.utf8.count <= 15, let n = Int(cl) else {
                return fail(400, "content-length")
            }
            length = n
        }
        let conn = (headers["connection"] ?? "").lowercased()
        let keepAlive = version == "HTTP/1.1" ? !conn.contains("close") : conn.contains("keep-alive")
        let expect = (headers["expect"] ?? "").lowercased() == "100-continue"
        let head = HTTPHead(method: method, target: target, version: version, headers: headers, contentLength: length,
                            keepAlive: keepAlive, expectContinue: expect, remote: remote)
        state = .deciding(head)
        return .head(head)
    }
}

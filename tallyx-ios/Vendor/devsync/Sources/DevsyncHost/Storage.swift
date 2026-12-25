// Storage behind the relay engine: a small key/blob interface. Keys are "/"-separated names (`mb/<id>/meta.json`).
// The engine serialises every call on one queue, so implementations need no locking of their own.
import Foundation

public enum StorageError: Error, Equatable {
    case badKey(String)
    case io(String)
    case locked(String)
}

public protocol RelayStorage: AnyObject {
    /// The blob at `key`, or nil when there is none.
    func read(_ key: String) throws -> Data?
    /// Atomic: a reader (or a crash) sees the old blob or the new one, never a partial write.
    func write(_ key: String, _ data: Data) throws
    /// Removes the blob, or the whole subtree under `key`. Missing is fine.
    func remove(_ key: String) throws
    /// The names directly under `prefix` (files and directories), unordered. Missing prefix is empty.
    func list(_ prefix: String) throws -> [String]
}

/// A key is 1 to 8 components of `[A-Za-z0-9._-]`, none of them "." or "..": nothing can climb out of the root.
func validStorageKey(_ key: String) -> [String]? {
    let parts = key.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    guard !parts.isEmpty, parts.count <= 8 else { return nil }
    for p in parts {
        guard !p.isEmpty, p != ".", p != "..", p.utf8.count <= 255,
              p.utf8.allSatisfy({ ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || $0 == 45 || $0 == 46 || $0 == 95 })
        else { return nil }
    }
    return parts
}

/// For tests and ephemeral hosts.
public final class MemoryStorage: RelayStorage {
    private var blobs = [String: Data]()
    /// When set, `write` throws: for the fail-closed tests (503).
    public var failWrites = false

    public init() {}

    public func read(_ key: String) throws -> Data? {
        guard validStorageKey(key) != nil else { throw StorageError.badKey(key) }
        return blobs[key]
    }

    public func write(_ key: String, _ data: Data) throws {
        guard validStorageKey(key) != nil else { throw StorageError.badKey(key) }
        if failWrites { throw StorageError.io("write refused") }
        blobs[key] = data
    }

    public func remove(_ key: String) throws {
        guard validStorageKey(key) != nil else { throw StorageError.badKey(key) }
        blobs[key] = nil
        let p = key + "/"
        for k in blobs.keys where k.hasPrefix(p) { blobs[k] = nil }
    }

    public func list(_ prefix: String) throws -> [String] {
        guard validStorageKey(prefix) != nil else { throw StorageError.badKey(prefix) }
        let p = prefix + "/"
        var names = Set<String>()
        for k in blobs.keys where k.hasPrefix(p) {
            names.insert(String(k.dropFirst(p.count).split(separator: "/", maxSplits: 1)[0]))
        }
        return Array(names)
    }

    public var keys: [String] { Array(blobs.keys) }
}

/// Files under a directory the app passes in (on iOS, inside the app container). Writes are temp file + rename.
/// Holds an exclusive `flock` on `<root>/.lock` for its lifetime, so a second host on the same directory is refused.
public final class FileStorage: RelayStorage {
    public let root: URL
    private var lockFD: Int32 = -1
    private let fm = FileManager.default

    public init(directory: URL) throws {
        root = directory.standardizedFileURL
        do {
            try fm.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        } catch { throw StorageError.io("mkdir \(root.path): \(error)") }
        let fd = open(root.appendingPathComponent(".lock").path, O_CREAT | O_RDWR, 0o600)
        guard fd >= 0 else { throw StorageError.io("open lock: errno \(errno)") }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            close(fd)
            throw StorageError.locked(root.path)
        }
        lockFD = fd
    }

    deinit { if lockFD >= 0 { flock(lockFD, LOCK_UN); close(lockFD) } }

    private func url(_ key: String) throws -> URL {
        guard let parts = validStorageKey(key) else { throw StorageError.badKey(key) }
        return parts.reduce(root) { $0.appendingPathComponent($1) }
    }

    public func read(_ key: String) throws -> Data? {
        let u = try url(key)
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: u.path, isDirectory: &isDir), !isDir.boolValue else { return nil }
        do { return try Data(contentsOf: u) } catch { throw StorageError.io("read \(key): \(error)") }
    }

    public func write(_ key: String, _ data: Data) throws {
        let u = try url(key)
        do {
            try fm.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try data.write(to: u, options: .atomic)
        } catch { throw StorageError.io("write \(key): \(error)") }
    }

    public func remove(_ key: String) throws {
        let u = try url(key)
        guard fm.fileExists(atPath: u.path) else { return }
        do { try fm.removeItem(at: u) } catch { throw StorageError.io("remove \(key): \(error)") }
    }

    public func list(_ prefix: String) throws -> [String] {
        let u = try url(prefix)
        guard fm.fileExists(atPath: u.path) else { return [] }
        do { return try fm.contentsOfDirectory(atPath: u.path) } catch { throw StorageError.io("list \(prefix): \(error)") }
    }
}

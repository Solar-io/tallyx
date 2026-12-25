import Foundation
import SwiftData

/// One synced record in its canonical `RecordState` JSON. Device libraries only: the server store's
/// schema does not include this entity.
@Model
public final class DSRecordEntity {
    /// `coll|id`
    @Attribute(.unique) public var key: String
    public var coll: String
    public var id: String
    public var json: String

    public init(coll: String, id: String, json: String) {
        self.key = DSRecordEntity.key(coll: coll, id: id)
        self.coll = coll
        self.id = id
        self.json = json
    }

    public static func key(coll: String, id: String) -> String { coll + "|" + id }
}

/// The single meta row: `Persisted` minus `state`, as JSON.
@Model
public final class DSMetaEntity {
    @Attribute(.unique) public var key: String
    public var json: String

    public static let singletonKey = "meta"

    public init(json: String) {
        self.key = DSMetaEntity.singletonKey
        self.json = json
    }
}

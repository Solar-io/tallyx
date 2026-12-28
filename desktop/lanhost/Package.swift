// swift-tools-version:5.9
// The Mac app's local network host: devsync's DevsyncHost (vendored for the iPhone app) as a small
// program the app runs while "sync through this Mac" is on. Built by desktop/scripts/build.sh.
import PackageDescription

let package = Package(
    name: "tallyx-lanhost",
    platforms: [.macOS(.v14)],
    dependencies: [.package(name: "Devsync", path: "../../tallyx-ios/Vendor/devsync")],
    targets: [
        .target(name: "LanHostRules", dependencies: [.product(name: "DevsyncHost", package: "Devsync")]),
        .executableTarget(name: "tallyx-lanhost", dependencies: [
            "LanHostRules",
            .product(name: "DevsyncCore", package: "Devsync"),
            .product(name: "DevsyncHost", package: "Devsync"),
        ]),
        .testTarget(name: "LanHostRulesTests", dependencies: [
            "LanHostRules",
            .product(name: "DevsyncCore", package: "Devsync"),
            .product(name: "DevsyncHost", package: "Devsync"),
        ]),
    ]
)

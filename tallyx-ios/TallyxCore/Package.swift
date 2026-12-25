// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "TallyxCore",
    platforms: [
        .iOS(.v17),
        .macOS(.v14)
    ],
    products: [
        .library(
            name: "TallyxCore",
            targets: ["TallyxCore"]
        ),
    ],
    dependencies: [
        .package(url: "https://github.com/supabase/supabase-swift.git", from: "2.0.0"),
        // Vendored by scripts/vendor-devsync-swift.sh (D_DESIGN 4.1); pinned by Vendor/devsync/VERSION.
        .package(path: "../Vendor/devsync"),
    ],
    targets: [
        // Vendored TweetNaCl + BLAKE2 behind a libsodium-compatible sealed box (Sources/CSealedBox/README.md).
        .target(name: "CSealedBox"),
        .target(
            name: "TallyxCore",
            dependencies: [
                "CSealedBox",
                .product(name: "Supabase", package: "supabase-swift"),
                .product(name: "DevsyncCore", package: "Devsync"),
                .product(name: "DevsyncClient", package: "Devsync"),
                .product(name: "DevsyncHost", package: "Devsync"),
            ]
        ),
        .testTarget(
            name: "TallyxCoreTests",
            dependencies: ["TallyxCore"]
        ),
    ]
)

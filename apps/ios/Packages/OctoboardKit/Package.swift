// swift-tools-version: 6.0
// The app's code outside the app target, split by responsibility. Each layer depends only on the ones below it:
// features on the client state, the client state on the transport and the protocol, the transport on the protocol.
// macOS is listed so that the layers below the features can be tested on the host with `swift test`, without a
// simulator. The features are for iOS only, and a plain `swift test` builds them too, so `test:packages` builds only
// the test product.
//
// Third-party dependencies are pinned exactly, the transitive ones included, so a build resolves the same graph
// everywhere. Citadel (SSH) depends on a fork of swift-nio-ssh, pinned to the commit reviewed for it: its author's
// `citadel2` branch plus a Mac Catalyst build fix and a fix for a crash when a channel is torn down mid-transfer.
//
// The features layer renders Markdown with Textual (MIT) and highlights code and diffs with Highlightr (MIT).
// SwiftTerm (MIT) is the terminal engine, used only by the features layer and only behind the app's own
// `TerminalEngine` interface, so it can be replaced; its manifest lists swift-png and two build tools, pinned below
// with the rest.
import PackageDescription

// Project generation stages the checked iOS slices. Host tests only need the C declarations.
let binary = "Native/OctoboardDirect.xcframework"
let direct: [Target.Dependency] = [
  .target(name: "DirectHeaders", condition: .when(platforms: [.macOS])),
  .target(name: "OctoboardDirect", condition: .when(platforms: [.iOS])),
]

let package = Package(
  name: "OctoboardKit",
  defaultLocalization: "en",
  platforms: [.iOS(.v18), .macOS(.v15)],
  products: [
    .library(name: "OctoboardSSH", targets: ["OctoboardSSH"]),
    .library(name: "OctoboardProtocol", targets: ["OctoboardProtocol"]),
    .library(name: "OctoboardTransport", targets: ["OctoboardTransport"]),
    .library(name: "OctoboardClient", targets: ["OctoboardClient"]),
    .library(name: "OctoboardFeatures", targets: ["OctoboardFeatures"]),
  ],
  dependencies: [
    .package(url: "https://github.com/orlandos-nl/Citadel.git", exact: "0.12.1"),
    .package(url: "https://github.com/Wellz26/swift-nio-ssh.git", revision: "d88989f3d3bb1dfb2a38ce4af598afbf7fc3095c"),
    .package(url: "https://github.com/apple/swift-nio.git", exact: "2.105.0"),
    .package(url: "https://github.com/apple/swift-crypto.git", exact: "3.15.1"),
    .package(url: "https://github.com/apple/swift-log.git", exact: "1.17.2"),
    .package(url: "https://github.com/apple/swift-asn1.git", exact: "1.7.4"),
    .package(url: "https://github.com/apple/swift-atomics.git", exact: "1.3.1"),
    .package(url: "https://github.com/apple/swift-collections.git", exact: "1.7.6"),
    .package(url: "https://github.com/apple/swift-system.git", exact: "1.9.0"),
    .package(url: "https://github.com/attaswift/BigInt.git", exact: "5.7.0"),
    .package(url: "https://github.com/gonzalezreal/textual", exact: "0.5.0"),
    .package(url: "https://github.com/gonzalezreal/swiftui-math", exact: "0.1.0"),
    .package(url: "https://github.com/pointfreeco/swift-concurrency-extras", exact: "1.4.3"),
    .package(url: "https://github.com/raspu/Highlightr", exact: "2.3.0"),
    .package(url: "https://github.com/migueldeicaza/SwiftTerm.git", exact: "1.99.2"),
    .package(url: "https://github.com/tayloraswift/swift-png", exact: "4.5.1"),
    .package(url: "https://github.com/rarestype/h", exact: "1.0.1"),
    .package(url: "https://github.com/apple/swift-argument-parser", exact: "1.7.0"),
    .package(url: "https://github.com/apple/swift-docc-plugin", exact: "1.4.6"),
    .package(url: "https://github.com/swiftlang/swift-docc-symbolkit", exact: "1.0.0"),
  ],
  targets: [
    .target(name: "OctoboardProtocol"),
    .systemLibrary(name: "DirectHeaders"),
    .binaryTarget(name: "OctoboardDirect", path: binary),
    .target(name: "OctoboardTransport", dependencies: ["OctoboardProtocol"] + direct),
    .target(
      name: "OctoboardSSH",
      dependencies: [
        "OctoboardTransport", .product(name: "Citadel", package: "Citadel"),
        .product(name: "NIOSSH", package: "swift-nio-ssh"), .product(name: "NIOCore", package: "swift-nio"),
        .product(name: "NIOConcurrencyHelpers", package: "swift-nio"),
        .product(name: "Crypto", package: "swift-crypto"),
      ]),
    .target(name: "OctoboardClient", dependencies: ["OctoboardProtocol", "OctoboardTransport"]),
    .target(
      name: "OctoboardFeatures",
      dependencies: [
        "OctoboardClient", "OctoboardSSH",
        .product(name: "Textual", package: "textual"),
        .product(name: "Highlightr", package: "Highlightr"),
        .product(name: "SwiftTerm", package: "SwiftTerm"),
      ]),
    .testTarget(
      name: "OctoboardProtocolTests", dependencies: ["OctoboardProtocol"], resources: [.copy("Fixtures")]),
    // What every test target shares (a hand-moved clock); a target of its own so no test target depends on another.
    .target(name: "OctoboardTestSupport", path: "Tests/OctoboardTestSupport"),
    .testTarget(name: "OctoboardClientTests", dependencies: ["OctoboardClient", "OctoboardTestSupport"]),
    .testTarget(
      name: "OctoboardTransportTests", dependencies: ["OctoboardTransport", "OctoboardTestSupport"] + direct),
    .testTarget(
      name: "OctoboardSSHTests",
      dependencies: [
        "OctoboardSSH", .product(name: "Citadel", package: "Citadel"),
        .product(name: "NIOPosix", package: "swift-nio"),
      ]),
  ]
)

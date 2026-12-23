// swift-tools-version:5.10
// Stand 独立 App 纯原生路线 B —— 零第三方依赖（系统 SQLite3 + Foundation + SwiftUI）。
import PackageDescription

let package = Package(
    name: "StandKit",
    defaultLocalization: "zh-CN",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
    ],
    products: [
        .library(name: "StandKitCore", targets: ["StandKitCore"]),
        .library(name: "StandKitUI", targets: ["StandKitUI"]),
    ],
    targets: [
        // 契约层 + 本地库 + 同步（A 稿 :194 契约①：业务逻辑与状态存取不进界面层）。
        .target(name: "StandKitCore"),
        // SwiftUI 界面层（只渲染与输入；禁止 import SQLite3 / URLSession 细节）。
        .target(name: "StandKitUI", dependencies: ["StandKitCore"]),
        .testTarget(name: "StandKitCoreTests", dependencies: ["StandKitCore"]),
    ]
)

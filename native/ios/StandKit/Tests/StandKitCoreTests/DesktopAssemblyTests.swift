// B-6 桌面装配面单测（macOS 宿主）：同机凭据双形态解析 + 数据自有根路径。
// 凭据纪律：全程注入临时目录 authURL 与注入式 env 字典——从不触真实
// ~/.stand/auth.json；样例值是字面量不是真凭据。

#if os(macOS)
import XCTest
import StandKitCore

final class DesktopFileCredentialTests: XCTestCase {
    private func write(_ content: String) throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("b6-cred-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent("auth.json")
        try Data(content.utf8).write(to: url)
        return url
    }

    /// env 注入优先于 auth.json（E2E 注入面语义），且值做首尾空白规整。
    func testEnvTokenWins() throws {
        let url = try write("\"file-token\"")
        XCTAssertEqual(
            DesktopFileCredential.token(environment: ["STANDKIT_GATEWAY_TOKEN": "  env-token  "],
                                        authURL: url),
            "env-token")
    }

    /// 主形态：引擎写腿的 JSON 字符串（GatewayClient.readToken 同形）。
    func testJSONStringForm() throws {
        let url = try write("\"file-token-123\"")
        XCTAssertEqual(DesktopFileCredential.token(environment: [:], authURL: url), "file-token-123")
    }

    /// 防御形态：对象 {token|value}（与 B-5 device-matrix.sh 提取口径一致）。
    func testObjectFormFallback() throws {
        XCTAssertEqual(
            DesktopFileCredential.token(environment: [:], authURL: try write(#"{"token": "obj-token"}"#)),
            "obj-token")
        XCTAssertEqual(
            DesktopFileCredential.token(environment: [:], authURL: try write(#"{"value": "v-token"}"#)),
            "v-token")
    }

    /// 缺席/垃圾/空白 = nil（显式无凭据，不猜）；STANDKIT_NO_FILE_CREDENTIAL=1
    /// 不读文件（离线腿确定性）。
    func testAbsentGarbageAndOptOut() throws {
        let missing = FileManager.default.temporaryDirectory
            .appendingPathComponent("b6-missing-\(UUID().uuidString)")
        XCTAssertNil(DesktopFileCredential.token(environment: [:], authURL: missing))
        XCTAssertNil(DesktopFileCredential.token(environment: [:], authURL: try write("")))
        XCTAssertNil(DesktopFileCredential.token(environment: [:], authURL: try write("not json {")))
        XCTAssertNil(DesktopFileCredential.token(environment: [:], authURL: try write("\"   \"")))
        XCTAssertNil(DesktopFileCredential.token(environment: [:], authURL: try write(#"{"other": "x"}"#)))
        let realFile = try write("\"file-token\"")
        XCTAssertNil(DesktopFileCredential.token(environment: ["STANDKIT_NO_FILE_CREDENTIAL": "1"],
                                                 authURL: realFile))
    }
}

final class DesktopStorePathsTests: XCTestCase {
    /// 真实形态：自有根在 ~/Library 下，与引擎数据根 ~/.stand 物理分离。
    func testDefaultLayoutIsOwnRootDistinctFromEngineRoot() {
        let home = URL(fileURLWithPath: "/Users/e2e-home", isDirectory: true)
        let root = DesktopStorePaths.appSupportDirectory(environment: [:], home: home)
        XCTAssertEqual(root.path, "/Users/e2e-home/Library/Application Support/space.mystand.desktop")
        XCTAssertEqual(DesktopStorePaths.mirrorURL(environment: [:], home: home).lastPathComponent,
                       "mirror.sqlite3")
        XCTAssertFalse(root.path.contains("/.stand"))
        XCTAssertEqual(DesktopStorePaths.cachesDirectory(environment: [:], home: home).path,
                       "/Users/e2e-home/Library/Caches/space.mystand.desktop")
    }

    /// env 隔离形态：全部路径收拢在注入根下（E2E 不污染真实用户目录）。
    func testEnvOverrideIsolatesAllPathsUnderRoot() {
        let env = ["STANDKIT_DESKTOP_HOME": "/tmp/b6-e2e-root"]
        XCTAssertEqual(DesktopStorePaths.appSupportDirectory(environment: env).path, "/tmp/b6-e2e-root")
        XCTAssertEqual(DesktopStorePaths.mirrorURL(environment: env).path, "/tmp/b6-e2e-root/mirror.sqlite3")
        XCTAssertEqual(DesktopStorePaths.cachesDirectory(environment: env).path, "/tmp/b6-e2e-root/Caches")
        // 空白注入 = 缺席（走真实形态）。
        let blank = ["STANDKIT_DESKTOP_HOME": "   "]
        XCTAssertFalse(DesktopStorePaths.appSupportDirectory(environment: blank).path.contains("b6-e2e-root"))
    }
}
#endif

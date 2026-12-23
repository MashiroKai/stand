// B-5 UpdateChecker 单测：URLProtocol 桩钉清单拉取/槽位解析/版本比较全路径。
// 夹具 JSON 与 scripts/publish-update.py --ios-app 的发射形逐字段同源。

import Foundation
import Testing
@testable import StandKitCore

// URLProtocol 桩：按 URL 返回预置体/状态码。
private final class StubUpdateProtocol: URLProtocol {
    nonisolated(unsafe) static var responder: ((URL) -> (Int, Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url, let respond = Self.responder else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let (status, data) = respond(url)
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@Suite("UpdateChecker", .serialized)
struct UpdateCheckerTests {
    private func makeChecker(url: URL?) -> UpdateChecker {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubUpdateProtocol.self]
        return UpdateChecker(manifestURL: url, session: URLSession(configuration: config))
    }

    // publish-update.py --ios-app 发射形（jar/desktop 同层并存，宽进解码）。
    private static let manifestFixture = """
    {
      "schema": 1,
      "channel": "beta",
      "version": "2026.12.23-beta.2",
      "build": "3b8764266",
      "publishedAt": "2026-12-23T10:00:00Z",
      "artifacts": {
        "jar": {"url": "https://oss.example/stand-assembly-2026.12.23-beta.2.jar",
                "sha256": "aa", "sizeBytes": 172230549},
        "desktop": {"win": {"url": "https://oss.example/stand-desktop-0.1.0-win-setup.exe",
                            "sha256": "bb", "sizeBytes": 7, "channel": "beta"},
                    "mac": {"url": "https://oss.example/stand-desktop-99.0-mac.dmg",
                            "sha256": "dd", "sizeBytes": 555777, "version": "99.0",
                            "channel": "e2e"}},
        "ios": {"app": {"url": "https://oss.example/stand-native-0.2.0.ipa",
                        "sha256": "cc", "sizeBytes": 12345678, "version": "0.2.0",
                        "channel": "beta"}}
      }
    }
    """

    private func stub(_ body: String, status: Int = 200) {
        StubUpdateProtocol.responder = { _ in (status, Data(body.utf8)) }
    }

    @Test("槽位版本更高 → available 全字段")
    func available() async {
        stub(Self.manifestFixture)
        let outcome = await makeChecker(url: URL(string: "https://oss.example/updates/manifest-beta.json"))
            .check(currentVersion: "0.1.0")
        guard case let .available(offer) = outcome else {
            Issue.record("期望 available，得到 \(outcome)")
            return
        }
        #expect(offer.version == "0.2.0")
        #expect(offer.url == "https://oss.example/stand-native-0.2.0.ipa")
        #expect(offer.sha256 == "cc")
        #expect(offer.sizeBytes == 12_345_678)
        #expect(offer.channel == "beta")
    }

    @Test("槽位版本相同 → upToDate")
    func upToDate() async {
        stub(Self.manifestFixture)
        let outcome = await makeChecker(url: URL(string: "https://oss.example/m.json")!)
            .check(currentVersion: "0.2.0")
        #expect(outcome == .upToDate(current: "0.2.0", slotVersion: "0.2.0"))
    }

    @Test("无 ios 键（jar-only 老清单）→ noIOSlot")
    func noSlot() async {
        stub("""
        {"schema": 1, "channel": "beta", "version": "2026.12.23-beta.2",
         "build": "3b8764266", "publishedAt": "2026-12-23T10:00:00Z",
         "artifacts": {"jar": {"url": "https://oss.example/x.jar", "sha256": "aa", "sizeBytes": 1}}}
        """)
        let outcome = await makeChecker(url: URL(string: "https://oss.example/m.json")!)
            .check(currentVersion: "0.1.0")
        #expect(outcome == .noIOSlot(current: "0.1.0"))
    }

    @Test("HTTP 404 → unreachable")
    func httpFailure() async {
        stub("nope", status: 404)
        let outcome = await makeChecker(url: URL(string: "https://oss.example/m.json")!)
            .check(currentVersion: "0.1.0")
        guard case let .unreachable(reason) = outcome else {
            Issue.record("期望 unreachable，得到 \(outcome)")
            return
        }
        #expect(reason.contains("404"))
    }

    @Test("坏 JSON → unreachable")
    func badJSON() async {
        stub("<html>not json</html>")
        let outcome = await makeChecker(url: URL(string: "https://oss.example/m.json")!)
            .check(currentVersion: "0.1.0")
        guard case .unreachable = outcome else {
            Issue.record("期望 unreachable，得到 \(outcome)")
            return
        }
    }

    @Test("清单地址未配置 → unreachable")
    func noURL() async {
        let outcome = await makeChecker(url: nil).check(currentVersion: "0.1.0")
        guard case let .unreachable(reason) = outcome else {
            Issue.record("期望 unreachable，得到 \(outcome)")
            return
        }
        #expect(reason.contains("未配置"))
    }

    @Test("compareVersions：核心段/预发布/垃圾段")
    func versionCompare() {
        #expect(UpdateChecker.compareVersions("0.2.0", "0.1.0") == 1)
        #expect(UpdateChecker.compareVersions("0.1.0", "0.2.0") == -1)
        #expect(UpdateChecker.compareVersions("0.1.0", "0.1.0") == 0)
        #expect(UpdateChecker.compareVersions("0.1", "0.1.0") == 0)          // 缺段 = 0
        #expect(UpdateChecker.compareVersions("0.10.0", "0.9.0") == 1)       // 数字逐位
        #expect(UpdateChecker.compareVersions("0.2.0", "0.2.0-beta.1") == 1) // 正式 > 预发布
        #expect(UpdateChecker.compareVersions("0.2.0-beta.1", "0.2.0-beta.1") == 0)
        #expect(UpdateChecker.compareVersions("0.2.0-beta.2", "0.2.0-beta.1") == 1)
        #expect(UpdateChecker.compareVersions("x.y", "0.0.0") == 0)          // 垃圾段 = 0 宽进
    }

    // MARK: - B-7 桌面槽（checkMac）

    @Test("桌面槽版本更高 → available 全字段（checkMac）")
    func macAvailable() async {
        stub(Self.manifestFixture)
        let outcome = await makeChecker(url: URL(string: "https://oss.example/m.json")!)
            .checkMac(currentVersion: "0.1.0")
        guard case let .available(offer) = outcome else {
            Issue.record("期望 available，得到 \(outcome)")
            return
        }
        #expect(offer.version == "99.0")
        #expect(offer.url == "https://oss.example/stand-desktop-99.0-mac.dmg")
        #expect(offer.sha256 == "dd")
        #expect(offer.sizeBytes == 555_777)
        #expect(offer.channel == "e2e")
    }

    @Test("桌面槽版本相同 → upToDate")
    func macUpToDate() async {
        stub(Self.manifestFixture)
        let outcome = await makeChecker(url: URL(string: "https://oss.example/m.json")!)
            .checkMac(currentVersion: "99.0")
        #expect(outcome == .upToDate(current: "99.0", slotVersion: "99.0"))
    }

    @Test("无 desktop 键（jar-only 老清单）→ noDesktopSlot")
    func macNoSlot() async {
        stub("""
        {"schema": 1, "channel": "beta", "version": "2026.12.23-beta.2",
         "build": "3b8764266", "publishedAt": "2026-12-23T10:00:00Z",
         "artifacts": {"jar": {"url": "https://oss.example/x.jar", "sha256": "aa", "sizeBytes": 1}}}
        """)
        let outcome = await makeChecker(url: URL(string: "https://oss.example/m.json")!)
            .checkMac(currentVersion: "0.1.0")
        #expect(outcome == .noDesktopSlot(current: "0.1.0"))
    }

    @Test("桌面槽缺 version 键（B-7 前旧形清单）→ unreachable 显式降级")
    func macSlotMissingVersion() async {
        stub("""
        {"schema": 1, "channel": "beta", "version": "2026.12.23-beta.2",
         "artifacts": {"desktop": {"mac": {"url": "https://oss.example/stand-desktop-0.1.0-mac.dmg",
           "sha256": "dd", "sizeBytes": 1, "channel": "beta"}}}}
        """)
        let outcome = await makeChecker(url: URL(string: "https://oss.example/m.json")!)
            .checkMac(currentVersion: "0.1.0")
        guard case let .unreachable(reason) = outcome else {
            Issue.record("期望 unreachable，得到 \(outcome)")
            return
        }
        #expect(reason.contains("version"))
    }
}

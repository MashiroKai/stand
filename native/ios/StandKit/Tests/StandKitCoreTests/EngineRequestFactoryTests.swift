// 请求构造测试：钉路径/查询/鉴权头（不发网络）。
// 契约锚点：SessionRoutes.scala 的 GET /api/sessions 与 GET /api/sessions/{id}/history。

import XCTest
@testable import StandKitCore

final class EngineRequestFactoryTests: XCTestCase {

    private let config = EngineConfig(baseURL: URL(string: "http://127.0.0.1:6138")!)

    func testSessionListPath() throws {
        let req = try EngineRequestFactory.sessionList(config: config)
        XCTAssertEqual(req.url?.absoluteString, "http://127.0.0.1:6138/api/sessions")
        XCTAssertEqual(req.httpMethod, "GET")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Accept"), "application/json")
        XCTAssertNil(req.value(forHTTPHeaderField: "Authorization"), "无凭据时不得带鉴权头")
    }

    func testHistoryQueryPagingAndLatest() throws {
        let req = try EngineRequestFactory.history(
            sessionId: "sess-1", limit: 50, offset: nil, latest: true, config: config)
        XCTAssertEqual(req.url?.path, "/api/sessions/sess-1/history")
        let items = URLComponents(url: req.url!, resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertTrue(items.contains(URLQueryItem(name: "limit", value: "50")))
        XCTAssertTrue(items.contains(URLQueryItem(name: "latest", value: "true")))
        XCTAssertFalse(items.contains { $0.name == "offset" }, "latest 腿不带 offset（引擎回填）")
    }

    func testHistoryOffsetPage() throws {
        let req = try EngineRequestFactory.history(
            sessionId: "sess-1", limit: 100, offset: 200, latest: false, config: config)
        let items = URLComponents(url: req.url!, resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertTrue(items.contains(URLQueryItem(name: "offset", value: "200")))
        XCTAssertFalse(items.contains { $0.name == "latest" })
    }

    func testBearerCredentialGoesToHeaderOnly() throws {
        var cfg = config
        cfg.credential = .bearer("secret-token-value")
        let req = try EngineRequestFactory.sessionList(config: cfg)
        XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer secret-token-value")
        // 凭据纪律：值只进出站头—— URLRequest 序列化面（httpBody）必须为空。
        XCTAssertNil(req.httpBody)
        XCTAssertNil(req.httpBodyStream)
    }
}

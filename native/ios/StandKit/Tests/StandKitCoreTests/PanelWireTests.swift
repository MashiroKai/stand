// 面板数据面 wire 解码测试（B-9 ①）：DTO 夹具 = 引擎应答实形转录（SocialRoutes/
// RecordingRoutes/CanvasFavoritesRoutes/ProjectsRoutes/PresenceRoutes/HealthRoutes
// 的 Encoder 键面，2026-12-24 逐项提取）——加宽纪律钉住：未知键忽略、可选键缺省、
// display_name snake_case 落位。请求面钉住 panelGet 路径/查询/头与 sessionRead POST。

import XCTest
@testable import StandKitCore

final class PanelWireTests: XCTestCase {

    private let config = EngineConfig(
        baseURL: URL(string: "http://127.0.0.1:6138")!, credential: .bearer("test-token"))

    // MARK: 联系人（GET /api/friends）

    func testFriendsPageDecodesSnakeCaseDisplayName() throws {
        let json = """
        {"friends":[{"userId":"u1","username":"alice","display_name":"Alice","avatar":null,
          "since":1700000000000,"blocked":false,"remark":"备注A","bio":"bio","muted":false,
          "pinned":false}],"incoming":[{"requestId":"r1","from":{"userId":"u2","username":"bob",
          "display_name":null,"avatar":null,"since":null,"blocked":false,"remark":null,"bio":null,
          "muted":null,"pinned":null},"note":"hi","createdAt":1700000000001}],"outgoing":[]}
        """
        let page = try JSONDecoder().decode(FriendsPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.friends.count, 1)
        XCTAssertEqual(page.friends[0].displayName, "Alice")
        // 显示名序：remark 优先（web friendName 同序）。
        XCTAssertEqual(page.friends[0].label, "备注A")
        XCTAssertEqual(page.incoming[0].from?.label, "bob") // display_name/remark 缺 → username 兜底
        XCTAssertEqual(page.outgoing.count, 0)
    }

    func testGroupInvitesEnvelope() throws {
        let json = """
        {"incoming":[{"inviteId":"i1","groupId":"g1","title":"群","inviter":{"userId":"u9",
          "username":null,"display_name":"U9","avatar":null,"since":null,"blocked":false,
          "remark":null,"bio":null,"muted":null,"pinned":null},"createdAt":1700000000002}]}
        """
        let page = try JSONDecoder().decode(GroupInvitesPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.incoming[0].title, "群")
        XCTAssertEqual(page.incoming[0].inviter?.label, "U9")
    }

    // MARK: 录音（GET /api/recordings + /api/recording-engines）

    func testRecordingsPageDecodesSummarySubsetAndIgnoresUnknownKeys() throws {
        let json = """
        {"ok":true,"recordings":[{"id":"r1","title":"周会","createdAtMs":1700000000000,
          "updatedAtMs":1700000001000,"status":"completed","progress":null,"etaS":null,
          "engineId":null,"engineName":"eng","usedBackupEngine":false,"audioPath":null,
          "sourceUrl":null,"mimeType":null,"sizeBytes":1024,"durationS":75,"error":null,
          "capabilities":{"diarization":true,"timestamps":false,"terms":false,"voiceprint":false},
          "truncated":false,"hotwords":null,"projectId":null,"speakerCount":null,"segmentCount":3}]}
        """
        let page = try JSONDecoder().decode(RecordingsPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.recordings[0].id, "r1")
        XCTAssertEqual(page.recordings[0].status, "completed")
        XCTAssertEqual(page.recordings[0].durationS, 75)
    }

    func testRecordingEnginesPageDecodes() throws {
        let json = """
        {"ok":true,"engines":[{"id":"e1","name":"测试引擎","protocol":"ws","endpoint":null,
          "model":null,"hasKey":false,"appId":null,"hasToken":false,"maxDurationS":3600,
          "timeoutS":30,"ssdVersion":null,"createdAtMs":0,"role":"default"}],
         "defaultEngineId":"e1","backupEngineId":null,"voiceprintThreshold":0.6,
         "voiceprintMinSpeechS":2}
        """
        let page = try JSONDecoder().decode(RecordingEnginesPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.engines[0].name, "测试引擎")
        XCTAssertEqual(page.engines[0].role, "default")
        XCTAssertEqual(page.defaultEngineId, "e1")
    }

    // MARK: 收藏 / 项目 / 插件 / 用量

    func testCanvasFavoritesPageDecodes() throws {
        let json = """
        {"version":3,"list":[{"path":"/w/notes/a.md","title":"A 文档","savedAt":1700000000000}]}
        """
        let page = try JSONDecoder().decode(CanvasFavoritesPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.version, 3)
        XCTAssertEqual(page.list[0].title, "A 文档")
    }

    func testProjectsPageDecodesRowSubset() throws {
        let json = """
        {"projects":[{"id":"p1","name":"proj","workspace":"/w/proj","agentFile":null,
          "description":"说明","createdAt":1700000000000,"origin":null,"device":null,
          "local":true,"botIds":["b1"],"botNames":["质检员"],"bots":[{"id":"b1","name":"质检员","isDefault":true}]}],
         "unmounted":[],"dataRoot":"/d"}
        """
        let page = try JSONDecoder().decode(ProjectsPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.projects[0].name, "proj")
        XCTAssertEqual(page.projects[0].botNames, ["质检员"])
        XCTAssertEqual(page.projects[0].description, "说明")
    }

    func testPluginsPageDecodesManifestSubset() throws {
        // approvalManifest 32 键恒写（PluginRegistry.scala:398-490）——本端只解码
        // 渲染面子集，其余键（trust/viewers/mcpServers/…）忽略不炸。
        let json = """
        {"plugins":[{"name":"demo","version":"1.2.0","description":"d","builtin":false,
          "type":"local","projects":[],"scope":"global","author":"x","homepage":null,
          "repository":null,"license":null,"keywords":[],"useWhen":null,"digest":"abc",
          "fileCount":2,"trusted":true,"blocked":false,"contentChanged":false,
          "trust":{"status":"trusted","approvedAt":1,"digest":"abc"},
          "dispatch":{"enabled":true,"authorEnabled":true,"transitionActive":false,"reason":null},
          "skills":[{"id":"s1","description":"Skill one","preview":null}],
          "mcpServers":[],"toolsExtension":null,"engineTools":[],"bot":null,
          "viewerContributions":null,"viewers":null,"kind":["plugin"],"engines":[],
          "warnings":[],"flags":[],"changeSummary":{"kind":"unchanged"}}],
         "rejected":[{"name":"bad","reason":"签名缺失"}],"viewerPrefs":{"openWith":[]}}
        """
        let page = try JSONDecoder().decode(PluginsPage.self, from: Data(json.utf8))
        let p = try XCTUnwrap(page.plugins.first)
        XCTAssertEqual(p.name, "demo")
        XCTAssertEqual(p.enabled, true)
        XCTAssertEqual(p.kind, "plugin") // 引擎 kind 实形 = 数组 → join 成展示串
        XCTAssertEqual(p.skills?.count, 1)
        XCTAssertEqual(page.rejected.first?.reason, "签名缺失")
    }

    func testPluginsPageToleratesStringKind() throws {
        // 旧读数形 kind 为字符串——宽容双收（B-9 E2E 实证引擎实形 = 数组）。
        let json = """
        {"plugins":[{"name":"legacy","kind":"plugin"}],"rejected":[]}
        """
        let page = try JSONDecoder().decode(PluginsPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.plugins.first?.kind, "plugin")
    }

    func testUsageAggregateDecodesTotalsAndBuckets() throws {
        let json = """
        {"totalInput":1200,"totalOutput":340,"totalCacheRead":50,"totalCacheWrite":0,
         "count":7,"costEquivalent":0.5,"buckets":[{"key":"2026-12-24","count":2,
         "inputTokens":100,"outputTokens":20,"cacheReadTokens":5,"cacheWriteTokens":0,
         "costEquivalent":0.1}]}
        """
        let agg = try JSONDecoder().decode(UsageAggregate.self, from: Data(json.utf8))
        XCTAssertEqual(agg.totalInput, 1200)
        XCTAssertEqual(agg.buckets[0].key, "2026-12-24")
        XCTAssertEqual(agg.buckets[0].count, 2)
    }

    // MARK: 请求构造（路径/查询/方法/头）

    func testPanelGetPathsAndAuth() throws {
        let req = try EngineRequestFactory.panelGet(path: "api/friends", config: config)
        XCTAssertEqual(req.url?.absoluteString, "http://127.0.0.1:6138/api/friends")
        XCTAssertEqual(req.httpMethod, "GET")
        // 凭据只落请求头（secrets 铁律）。
        XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer test-token")
    }

    func testUsageAggregateQueryParams() throws {
        let req = try EngineRequestFactory.panelGet(
            path: "api/usage/aggregate",
            query: [URLQueryItem(name: "dim", value: "day"),
                    URLQueryItem(name: "from", value: "100"),
                    URLQueryItem(name: "to", value: "200")],
            config: config)
        XCTAssertEqual(req.url?.path, "/api/usage/aggregate")
        let comps = URLComponents(url: try XCTUnwrap(req.url), resolvingAgainstBaseURL: false)
        let items = Dictionary(uniqueKeysWithValues: (comps?.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        XCTAssertEqual(items["dim"], "day")
        XCTAssertEqual(items["from"], "100")
        XCTAssertEqual(items["to"], "200")
    }

    func testSessionReadIsPostToSessionPath() throws {
        let req = try EngineRequestFactory.sessionRead(sessionId: "s1", config: config)
        XCTAssertEqual(req.httpMethod, "POST")
        XCTAssertEqual(req.url?.path, "/api/sessions/s1/read")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer test-token")
    }
}

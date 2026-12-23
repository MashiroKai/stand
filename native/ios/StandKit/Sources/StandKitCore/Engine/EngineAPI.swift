// 引擎 API 客户端契约（A 稿 :194 契约②：协议是长期契约）。
//
// 本协议是原生端与引擎之间的**稳定缝**：B-0 离线镜像、B-1 真凭据在线读、B-2 发件箱
// 都对同一契约编程；替换实现（URLSession / 测试桩 / 将来的 WS 双通道）不动消费方。
// 鉴权：引擎为 GatewayAuth token 面；B-0 仅留凭据注入点，B-1 接 console-ticket 真链路。
// 凭据纪律：值只经请求头出站，不打日志、不落盘（secrets 铁律）。

import Foundation

/// 引擎 API 契约。方法集 = B-0 的最小只读面 + B-3 媒体附件面；扩面按批加法扩展。
public protocol EngineAPI: Sendable {
    /// `GET /api/sessions`（index-only 会话列表 + activeId）。
    func sessionList() async throws -> SessionListPage
    /// `GET /api/sessions/{id}/history`（分页；`latest=true` 取最新一页）。
    func history(sessionId: String, limit: Int?, offset: Int?, latest: Bool) async throws -> HistoryPage
    /// `POST /api/nf-ticket`（B-3 媒体面：按引擎侧路径签发短时票；应答含 cid/sha256/size）。
    func mintMediaTickets(sessionId: String, paths: [String]) async throws -> [MediaTicket]
    /// `GET /api/nf-obj/<cid>/<name>`（内容寻址读；`width` = 服务端缩略腿 `?w=`）。
    func fetchMediaObject(cid: String, name: String, width: Int?) async throws -> Data
    /// `GET /api/nf-file?path=&ticket=`（票据腿读；cid 缺席时的回落腿）。
    func fetchMediaByTicket(path: String, ticket: String) async throws -> Data

    // MARK: B-9 面板数据面（图标栏八入口取数；默认实现见 EnginePanelAPI.swift
    // 扩展 = 未接抛 invalidURL——既有测试桩零改动，URLSessionEngineAPI 全量覆写。
    // 注意：这些必须是协议**要求**——只写扩展默认时 existential 调用永不落到
    // 具体实现（B-9 E2E 六面板全哑的根因）。

    /// `POST /api/sessions/{id}/read`（打开会话已读回执；应答 {ok,sessionId,hasUnread:false}）。
    func markSessionRead(sessionId: String) async throws
    /// `GET /api/friends`（好友 + 好友请求双向列表）。
    func friends() async throws -> FriendsPage
    /// `GET /api/groups/invites`（群邀请透传信封 {"incoming":[…]}）。
    func groupInvites() async throws -> GroupInvitesPage
    /// `GET /api/recordings`（录音任务列表）。
    func recordings() async throws -> RecordingsPage
    /// `GET /api/recording-engines`（录音引擎清单 + 默认/备援）。
    func recordingEngines() async throws -> RecordingEnginesPage
    /// `GET /api/canvas-favorites`（画布收藏 {version, list:[…]}）。
    func canvasFavorites() async throws -> CanvasFavoritesPage
    /// `GET /api/projects`（项目清单 {projects, unmounted, dataRoot}）。
    func projects() async throws -> ProjectsPage
    /// `GET /api/plugins`（插件审批清单 {plugins, rejected, viewerPrefs}）。
    func plugins() async throws -> PluginsPage
    /// `GET /api/usage/aggregate`（用量合计 + 分桶；`dim` ∈ provider|model|
    /// provider_model|agent|category|hour|day，缺席 = 仅合计）。
    func usageAggregate(dim: String?, fromMs: Int64?, toMs: Int64?) async throws -> UsageAggregate
}

/// nf-ticket 应答里按路径签发的票（对齐锚点 NfFileRoutes.scala `POST /api/nf-ticket`：
/// 应答壳 {"tickets":{<请求路径>:{t,exp,uses,size,cid,sha256,…}},"rejected":[…]}；
/// cid/sha256 超 MaxCidBytes / 不可读时为 null——回落票据腿）。
public struct MediaTicket: Equatable, Sendable {
    /// 请求键（应答 tickets 对象的键 = 传入 path）。
    public let path: String
    /// 短时票 token（`t`）。
    public let token: String
    public let expiresAtMs: Int64?
    public let uses: Int?
    public let size: Int64?
    /// 内容寻址 id（对象复用批：服务端自算；null = 缺席回落）。
    public let cid: String?
    public let sha256: String?

    public init(path: String, token: String, expiresAtMs: Int64?, uses: Int?,
                size: Int64?, cid: String?, sha256: String?) {
        self.path = path
        self.token = token
        self.expiresAtMs = expiresAtMs
        self.uses = uses
        self.size = size
        self.cid = cid
        self.sha256 = sha256
    }
}

/// 引擎连接配置。
public struct EngineConfig: Sendable {
    /// 引擎自伺服基址，如 `http://127.0.0.1:6138`（局域网 = `http://<engine-host>:6138`）。
    public var baseURL: URL
    public var credential: EngineCredential
    public var timeoutSeconds: TimeInterval

    public init(baseURL: URL, credential: EngineCredential = .none, timeoutSeconds: TimeInterval = 15) {
        self.baseURL = baseURL
        self.credential = credential
        self.timeoutSeconds = timeoutSeconds
    }
}

/// 凭据注入点。值**只**出现在请求头出站瞬间；禁止写日志/写盘/写遥测。
public enum EngineCredential: Sendable {
    case none
    case bearer(String)
    // console-ticket 兑换链（POST /api/auth/console-ticket → GET /?ticket 会话 cookie）
    // 属**环回腿**语义（GatewayAuth.localTicketOnLeg：local-ticket 会话只在真环回 socket
    // 作数），跨机拓扑（模拟器/真机 → 另一台机器上的引擎）不可用；App 与引擎同机形态
    // （B-6 桌面原生）再接，B-1 的跨机在线腿 = `.bearer(file-token)`。
}

/// 引擎 API 错误（可分形：B-1 的离线横幅/静默退避按 case 分流）。
public enum EngineAPIError: Error, Equatable, Sendable {
    case invalidURL
    case transport(String)
    case httpStatus(Int, body: Data?)
    case decoding(String)
}

// MARK: - 请求构造（独立成函数供测试钉路径/查询/头，不发起网络）

public enum EngineRequestFactory {

    /// 构造 `GET /api/sessions`。
    public static func sessionList(config: EngineConfig) throws -> URLRequest {
        guard let url = URL(string: "api/sessions", relativeTo: config.baseURL) else {
            throw EngineAPIError.invalidURL
        }
        var req = URLRequest(url: url, timeoutInterval: config.timeoutSeconds)
        req.httpMethod = "GET"
        return try finalize(&req, config: config)
    }

    /// 构造 `GET /api/sessions/{id}/history`。
    /// `limit=nil` → 引擎缺省页（50）；`latest=true` → `offset` 由引擎回填（total-limit）。
    public static func history(
        sessionId: String,
        limit: Int?,
        offset: Int?,
        latest: Bool,
        config: EngineConfig
    ) throws -> URLRequest {
        guard let base = URL(string: "api/sessions", relativeTo: config.baseURL) else {
            throw EngineAPIError.invalidURL
        }
        var comps = URLComponents(url: base.appendingPathComponent(sessionId).appendingPathComponent("history"),
                                  resolvingAgainstBaseURL: true)!
        var items: [URLQueryItem] = []
        if let limit { items.append(URLQueryItem(name: "limit", value: String(limit))) }
        if let offset { items.append(URLQueryItem(name: "offset", value: String(offset))) }
        if latest { items.append(URLQueryItem(name: "latest", value: "true")) }
        if !items.isEmpty { comps.queryItems = items }
        guard let finalURL = comps.url else { throw EngineAPIError.invalidURL }
        var req = URLRequest(url: finalURL, timeoutInterval: config.timeoutSeconds)
        req.httpMethod = "GET"
        return try finalize(&req, config: config)
    }

    /// 统一收尾：鉴权头 + Accept。凭据值只在这里出站。
    static func finalize(_ req: inout URLRequest, config: EngineConfig) throws -> URLRequest {
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        switch config.credential {
        case .none:
            break
        case .bearer(let token):
            // 出站瞬间拼头；不落任何日志。
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        return req
    }

    // MARK: 媒体面（B-3；对齐锚点 NfFileRoutes.scala）

    /// `POST /api/nf-ticket`——按引擎侧绝对路径签发短时票。
    public static func mediaTickets(
        sessionId: String, paths: [String], config: EngineConfig
    ) throws -> URLRequest {
        guard let url = URL(string: "api/nf-ticket", relativeTo: config.baseURL) else {
            throw EngineAPIError.invalidURL
        }
        var req = URLRequest(url: url, timeoutInterval: config.timeoutSeconds)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = ["sessionId": sessionId, "paths": paths]
        guard JSONSerialization.isValidJSONObject(body),
              let data = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        else { throw EngineAPIError.invalidURL }
        req.httpBody = data
        return try finalize(&req, config: config)
    }

    /// `GET /api/nf-obj/<cid>/<name>`——内容寻址读；`width` 走服务端缩略腿 `?w=`。
    public static func mediaObject(
        cid: String, name: String, width: Int?, config: EngineConfig
    ) throws -> URLRequest {
        guard let base = URL(string: "api/nf-obj", relativeTo: config.baseURL) else {
            throw EngineAPIError.invalidURL
        }
        var comps = URLComponents(url: base
            .appendingPathComponent(cid)
            .appendingPathComponent(name), resolvingAgainstBaseURL: true)!
        if let width, width > 0 { comps.queryItems = [URLQueryItem(name: "w", value: String(width))] }
        guard let finalURL = comps.url else { throw EngineAPIError.invalidURL }
        var req = URLRequest(url: finalURL, timeoutInterval: config.timeoutSeconds)
        req.httpMethod = "GET"
        return try finalize(&req, config: config)
    }

    /// `GET /api/nf-file?path=&ticket=`——票据腿读（cid 缺席回落）。
    public static func mediaByTicket(
        path: String, ticket: String, config: EngineConfig
    ) throws -> URLRequest {
        guard let base = URL(string: "api/nf-file", relativeTo: config.baseURL) else {
            throw EngineAPIError.invalidURL
        }
        var comps = URLComponents(url: base, resolvingAgainstBaseURL: true)!
        comps.queryItems = [
            URLQueryItem(name: "path", value: path),
            URLQueryItem(name: "ticket", value: ticket),
        ]
        guard let finalURL = comps.url else { throw EngineAPIError.invalidURL }
        var req = URLRequest(url: finalURL, timeoutInterval: config.timeoutSeconds)
        req.httpMethod = "GET"
        return try finalize(&req, config: config)
    }

    // MARK: 面板数据面（B-9 ①）：路径对齐锚点见 EnginePanelAPI.swift 头注

    /// 面板 GET 构造（相对路径含子路径；query 逐项拼接，空 query 不落 ?）。
    public static func panelGet(
        path: String, query: [URLQueryItem] = [], config: EngineConfig
    ) throws -> URLRequest {
        guard let base = URL(string: path, relativeTo: config.baseURL) else {
            throw EngineAPIError.invalidURL
        }
        var req = URLRequest(url: base, timeoutInterval: config.timeoutSeconds)
        req.httpMethod = "GET"
        if !query.isEmpty {
            guard var comps = URLComponents(url: base, resolvingAgainstBaseURL: true) else {
                throw EngineAPIError.invalidURL
            }
            comps.queryItems = query
            guard let finalURL = comps.url else { throw EngineAPIError.invalidURL }
            req.url = finalURL
        }
        return try finalize(&req, config: config)
    }

    /// `POST /api/sessions/{id}/read`（B-9 打开会话已读回执；应答
    /// {ok,sessionId,hasUnread:false}，SessionRoutes.scala:439-452）。
    public static func sessionRead(sessionId: String, config: EngineConfig) throws -> URLRequest {
        guard let url = URL(string: "api/sessions", relativeTo: config.baseURL) else {
            throw EngineAPIError.invalidURL
        }
        var req = URLRequest(
            url: url.appendingPathComponent(sessionId).appendingPathComponent("read"),
            timeoutInterval: config.timeoutSeconds)
        req.httpMethod = "POST"
        return try finalize(&req, config: config)
    }
}

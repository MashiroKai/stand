// 引擎 API 客户端契约（A 稿 :194 契约②：协议是长期契约）。
//
// 本协议是原生端与引擎之间的**稳定缝**：B-0 离线镜像、B-1 真凭据在线读、B-2 发件箱
// 都对同一契约编程；替换实现（URLSession / 测试桩 / 将来的 WS 双通道）不动消费方。
// 鉴权：引擎为 GatewayAuth token 面；B-0 仅留凭据注入点，B-1 接 console-ticket 真链路。
// 凭据纪律：值只经请求头出站，不打日志、不落盘（secrets 铁律）。

import Foundation

/// 引擎 API 契约。方法集 = B-0 的最小只读面；扩面（发送/WS/媒体）按批加法扩展。
public protocol EngineAPI: Sendable {
    /// `GET /api/sessions`（index-only 会话列表 + activeId）。
    func sessionList() async throws -> SessionListPage
    /// `GET /api/sessions/{id}/history`（分页；`latest=true` 取最新一页）。
    func history(sessionId: String, limit: Int?, offset: Int?, latest: Bool) async throws -> HistoryPage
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
}

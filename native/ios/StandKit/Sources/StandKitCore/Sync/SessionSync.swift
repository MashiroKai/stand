// 拉取→镜像同步引擎（B-0 只读面：会话列表 + 最新一页历史）。
// 语义：拉取失败 = 抛错且**不动镜像**（离线先读的原点不被网络失败清掉）；
// 成功 = 写镜像 + 记 last_pulled_at_ms / activeId。

import Foundation

public struct SessionSyncEngine: Sendable {
    public let api: any EngineAPI
    public let mirror: SessionMirror

    public init(api: any EngineAPI, mirror: SessionMirror) {
        self.api = api
        self.mirror = mirror
    }

    /// 拉会话列表 → 镜像。返回落库会话数。
    @discardableResult
    public func pullSessionList() async throws -> Int {
        let page = try await api.sessionList()
        try mirror.upsertSessions(page.sessions)
        if let activeId = page.activeId {
            try mirror.setState("active_id", value: activeId)
        }
        try mirror.setState("last_pulled_at_ms", value: String(Int64(Date().timeIntervalSince1970 * 1000)))
        return page.sessions.count
    }

    /// 拉某会话最新一页历史 → 镜像（latest=true，引擎回填 offset）。
    /// 返回落库消息数。raw 行无损进 raw_json 列。
    @discardableResult
    public func pullLatestHistory(sessionId: String, limit: Int = 50) async throws -> Int {
        let page = try await api.history(sessionId: sessionId, limit: limit, offset: nil, latest: true)
        let rawRows = page.messages.map { encodeRaw($0) }
        try mirror.replaceMessages(
            sessionId: page.sessionId.isEmpty ? sessionId : page.sessionId,
            offset: page.offset,
            messages: page.messages,
            rawRows: rawRows)
        return page.messages.count
    }

    /// 变体键无损镜像：UiMessageDTO → 单行 JSON 对象（type/text/timestamp + 保留其余键）。
    /// 实现：直接对 DTO 按已知键重编码（B-0 公共键面）；B-3 扩渲染面时此处换全行捕获。
    func encodeRaw(_ m: UiMessageDTO) -> String {
        let obj: [String: Any] = [
            "type": m.type,
            "text": m.text,
            "timestamp": m.timestamp,
        ]
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
        else { return "{}" }
        return String(data: data, encoding: .utf8) ?? "{}"
    }
}

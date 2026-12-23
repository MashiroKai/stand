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
    /// 镜像语义 = 尾段覆盖：[page.offset, ∞) 清掉后整页插入（引擎「只增不减」出口）。
    /// 返回引擎应答页（调用方取 offset/hasMore 做「更早」分页游标）。
    @discardableResult
    public func pullLatestHistory(sessionId: String, limit: Int = 50) async throws -> HistoryPage {
        let page = try await api.history(sessionId: sessionId, limit: limit, offset: nil, latest: true)
        let rawRows = page.messages.enumerated().map { i, m in encodeRaw(m, rawRows: page.rawRows, index: i) }
        try mirror.replaceMessages(
            sessionId: page.sessionId.isEmpty ? sessionId : page.sessionId,
            offset: page.offset,
            messages: page.messages,
            rawRows: rawRows)
        return page
    }

    /// 拉某会话更早一页历史（正向分页腿：显式 limit+offset，latest=false）→ 镜像。
    /// 镜像语义 = 合并不删：[offset, offset+n) 覆盖写入，不动其后的已镜像行
    /// （引擎历史行落定后不变式；「更早」分页的游标与去重由调用方按 minSeq 推进）。
    @discardableResult
    public func pullHistoryPage(sessionId: String, limit: Int, offset: Int) async throws -> HistoryPage {
        let page = try await api.history(sessionId: sessionId, limit: limit, offset: offset, latest: false)
        let rawRows = page.messages.enumerated().map { i, m in encodeRaw(m, rawRows: page.rawRows, index: i) }
        try mirror.mergeMessages(
            sessionId: page.sessionId.isEmpty ? sessionId : page.sessionId,
            offset: page.offset,
            messages: page.messages,
            rawRows: rawRows)
        return page
    }

    /// 变体键无损镜像（B-3）：优先用 HistoryPage.rawRows（应答原文逐行捕获，
    /// attachments/tool/ask/askUser 等变体键保真）；rawRows 缺席（旧路径/测试桩）时
    /// 回退旧编码（已知公共键重编码）。
    func encodeRaw(_ m: UiMessageDTO, rawRows: [String], index: Int) -> String {
        if index < rawRows.count { return rawRows[index] }
        return encodeRaw(m)
    }

    /// 旧编码（回退腿）：UiMessageDTO → 单行 JSON 对象（type/text/timestamp + messageId 回显 +
    /// 保留其余公共键）。
    func encodeRaw(_ m: UiMessageDTO) -> String {
        var obj: [String: Any] = [
            "type": m.type,
            "text": m.text,
            "timestamp": m.timestamp,
        ]
        if let mid = m.messageId { obj["messageId"] = mid }
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
        else { return "{}" }
        return String(data: data, encoding: .utf8) ?? "{}"
    }
}

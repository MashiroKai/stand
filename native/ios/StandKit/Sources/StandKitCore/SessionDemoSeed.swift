// B-0 DEMO 种子：App 首启给本地库种三条示例会话 + 一页示例消息，让首个原生界面
// 有数据可看。🔴 B-1 接真引擎后由 App 工程移除调用（本文件保留到 B-1 收尾再删）。

import Foundation

public enum SessionDemoSeed {

    /// 库空才种（幂等）；种完置 active_id。
    public static func seedIfEmpty(_ mirror: SessionMirror) throws {
        guard try mirror.sessions().isEmpty else { return }
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let min: (Int64) -> Int64 = { now - $0 * 60_000 }

        try mirror.upsertSessions([
            SessionSummary(
                id: "demo-main", name: "Demo 主会话",
                createdAt: min(60), updatedAt: min(5), hasUnread: false,
                safetyMode: "confirm-edits", lastPreview: "这是演示数据；B-1 接真引擎后显示真实会话"),
            SessionSummary(
                id: "demo-bot", name: "Demo Bot 会话",
                createdAt: min(600), updatedAt: min(30), hasUnread: true,
                agentName: "Auto", safetyMode: "confirm-edits", sessionKind: "bot",
                lastPreview: "正在后台跑任务…"),
            SessionSummary(
                id: "demo-temp", name: "Demo 临时会话",
                createdAt: min(300), updatedAt: min(120), hasUnread: false,
                safetyMode: "auto-all", sessionKind: "temp", lastPreview: "一次性任务"),
        ])

        try mirror.replaceMessages(
            sessionId: "demo-main", offset: 0,
            messages: [
                UiMessageDTO(type: "user", text: "看看今天的构建日志", timestamp: min(6)),
                UiMessageDTO(type: "ai", text: "好的，这是演示数据（B-0 骨架）；B-1 接真引擎后这里是真实回答。", timestamp: min(5)),
            ],
            rawRows: ["{\"type\":\"user\"}", "{\"type\":\"ai\"}"])
        try mirror.setState("active_id", value: "demo-main")
    }
}

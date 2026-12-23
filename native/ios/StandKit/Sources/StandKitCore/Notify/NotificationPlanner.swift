// 本地通知决策面（B-4 系统能力）：纯函数零系统依赖——决定哪些引擎事件值得
// 弹本地通知。iOS 侧投递走 LocalNotificationScheduling（UNUserNotificationCenter
// 适配器）；推送面依赖证书（裁定④免费签名无推送证书），等证书——本地先行。
//
// B-4 规则（最小诚实面）：
//   · askUser 卡到站 → 「需要你作答」；仅 App 非前台（active）时打扰（前台卡面
//     即见，不重复打扰）；同 requestId 幂等压制（重复帧不重发）。
//   · 卡不可寻址（旧卡无 requestId）：仍可通知，去重键退化为 sessionId（同会话
//     至多一条在站）；点按深链退化为仅开会话。
//   · done/textDelta 等流式面不通知（噪声；B-4 不做每轮播报——缺项登记见
//     SYSTEM-CAPABILITIES.md）。

import Foundation

/// 通知决策输出（非 nil = 应投递）。
public struct NotificationDecision: Equatable, Sendable {
    public let identifier: String
    public let title: String
    public let body: String
    public let sessionId: String
    /// 点通知回 App 的深链（stand://session/<id>[?ask=<rid>]）。
    public let deepLink: String

    public init(identifier: String, title: String, body: String,
                sessionId: String, deepLink: String) {
        self.identifier = identifier
        self.title = title
        self.body = body
        self.sessionId = sessionId
        self.deepLink = deepLink
    }
}

public enum NotificationPlanner {

    /// 幂等键（路由器与决策面同律调用）：requestId 非空 = requestId（空白归一化为
    /// 缺席）；缺席/空白 = ask@<sessionId>（旧卡同会话至多一条在站）。
    public static func dedupKey(requestId: String?, sessionId: String) -> String {
        guard let rid = requestId?.trimmingCharacters(in: .whitespacesAndNewlines), !rid.isEmpty
        else { return "ask@\(sessionId)" }
        return rid
    }

    /// askUser 卡到站决策。appIsActive = 前台不打扰；alreadyNotified = 已投递幂等键集
    ///（调用方持有并回写）。返回 nil = 压制（前台 / 重复键）。
    public static func decisionForAsk(
        sessionId: String, sessionTitle: String, requestId: String?, question: String,
        appIsActive: Bool, alreadyNotified: Set<String>
    ) -> NotificationDecision? {
        guard !appIsActive else { return nil }
        let normalizedRequestId = requestId.map {
            $0.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let dedupKey = dedupKey(requestId: normalizedRequestId, sessionId: sessionId)
        guard !alreadyNotified.contains(dedupKey) else { return nil }
        let body = sessionTitle.isEmpty ? question : "\(sessionTitle)：\(question)"
        var link = "stand://session/\(encodePath(sessionId))"
        if let rid = normalizedRequestId, !rid.isEmpty {
            link += "?ask=\(encodePath(rid))"
        }
        return NotificationDecision(
            identifier: "ask-\(dedupKey)", title: "需要你作答", body: body,
            sessionId: sessionId, deepLink: link)
    }

    /// 路径段安全编码（sessionId/requestId 含特殊字符时深链仍可解析）。
    static func encodePath(_ raw: String) -> String {
        raw.addingPercentEncoding(withAllowedCharacters: pathAllowed) ?? raw
    }

    static let pathAllowed = CharacterSet(charactersIn:
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
}

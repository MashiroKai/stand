// 发送通道契约（B-2）：协议契约②的发送面。三条引擎发送腿（WS immediateInput /
// userMessage / REST turn）只有 WS 腿携带 clientMessageId —— 发送通道 = WS。
//
// 帧面（引擎实形，对齐锚点——改一侧必看另一侧）：
//   入站帧  {"type":"immediateInput","sessionId":…,"content":…,"clientMessageId":…}
//           → handleUserText → dispatchUserText（WsSessionChatHandlers.scala）
//   查重    AgentSession.checkDuplicate（recentMessageIds 末 100）→ 重复 =
//           {"type":"messageDuplicate","sessionId":…,"clientMessageId":…}（先收过 ⇒
//           视同已送达，不再起第二个 turn）
//   拒发    {"type":"workRefused","reason":…,"retryAfterMs":…}（可重试，留发件箱）
//   撤回    入站 {"type":"recallMessage","sessionId":…} → 删最后一条 user 行 →
//           {"type":"messageRecalled","sessionId":…,"success":bool}（仅回发请求者；
//           success=false = 没删成 ⇒ 客户端回读历史恢复镜像行）
//   握手    GET /ws，cookie 轨 + Bearer 轨（非浏览器客户端走 Bearer，WebSocketRoutes.scala）。
//
// 凭据纪律：token 只在请求头出站瞬间出现；不打日志、不落盘。

import Foundation

/// 引擎发来的发送面收据（receive 循环解析；其余帧类型 = 渲染/流面，B-2 忽略）。
public enum EngineSendReceipt: Equatable, Sendable {
    /// 服务端先收过同 clientMessageId ⇒ 该消息已送达（不再起第二 turn）。
    case duplicate(clientMessageId: String)
    /// 撤回应答：success=true = 引擎已删最后一条 user 行；false = 未删（镜像回读恢复）。
    case recalled(sessionId: String, success: Bool)
    /// 拒发（负载闸/座位闸）：可重试，发件箱条目保持 pending。
    case workRefused(reason: String, retryAfterMs: Int64)
    /// 引擎错误帧（type=="error"）：如实透传给发件箱记 last_error。
    case error(message: String)
}

/// 发送帧构造与收据解析（纯函数，零网络——单测钉 JSON 键面与解析宽严）。
public enum SendFrameFactory {

    /// 发送用户文本帧（immediateInput 直投腿 = 真人口径 WS 直投，fromUser=true）。
    public static func userText(sessionId: String, content: String, clientMessageId: String) -> String {
        let obj: [String: String] = [
            "type": "immediateInput",
            "sessionId": sessionId,
            "content": content,
            "clientMessageId": clientMessageId,
        ]
        return Self.encode(obj)
    }

    /// 撤回帧（删该会话最后一条 user 行）。
    public static func recall(sessionId: String) -> String {
        Self.encode(["type": "recallMessage", "sessionId": sessionId])
    }

    /// 收据解析：只认 messageDuplicate / messageRecalled / workRefused / error 四种；
    /// 其余帧（流式增量/sessionList/bridgeUser/…）→ nil（渲染面，B-2 不消费）。
    /// 加宽纪律：缺键安全（messageDuplicate 缺 clientMessageId ⇒ nil，不炸）。
    public static func parseReceipt(_ text: String) -> EngineSendReceipt? {
        guard let data = text.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return nil }
        switch obj["type"] as? String {
        case "messageDuplicate":
            guard let cmid = obj["clientMessageId"] as? String else { return nil }
            return .duplicate(clientMessageId: cmid)
        case "messageRecalled":
            guard let sid = obj["sessionId"] as? String else { return nil }
            return .recalled(sessionId: sid, success: (obj["success"] as? Bool) ?? false)
        case "workRefused":
            let reason = (obj["reason"] as? String) ?? ""
            let retry = (obj["retryAfterMs"] as? Int64) ?? ((obj["retryAfterMs"] as? Double).map { Int64($0) }) ?? 0
            return .workRefused(reason: reason, retryAfterMs: retry)
        case "error":
            let message = (obj["message"] as? String) ?? "engine error frame"
            return .error(message: message)
        default:
            return nil
        }
    }

    private static func encode(_ obj: [String: String]) -> String {
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
        else { return "{}" }
        return String(data: data, encoding: .utf8) ?? "{}"
    }
}

/// 发送通道契约。实现：URLSessionWebSocketChannel（真引擎）+ 测试桩。
/// 发送是 fire-frame 语义：写出成功 ≠ 已送达；送达确认走两条腿——
/// messageDuplicate 收据（重发场景）或镜像对账（history 行 messageId == cmid）。
public protocol EngineSendChannel: Sendable, AnyObject {
    /// 连接（幂等：已连 = 立即返回）。失败抛错，发件箱保持 pending。
    func connect() async throws
    /// 写出一条用户文本帧。传输层失败抛错（条目回 pending）；写出成功后等确认腿。
    func sendUserText(sessionId: String, content: String, clientMessageId: String) async throws
    /// 撤回该会话最后一条用户消息，等 messageRecalled 应答返回 success。
    /// 同一会话同时只允许一个在飞撤回（后到者等前者）。
    func recallLastUserMessage(sessionId: String) async throws -> Bool
    /// 发送面收据流（messageDuplicate 等）。
    var receipts: AsyncStream<EngineSendReceipt> { get }
    /// 连接建立事件流（每次握手成功 yield；重连补发的触发点）。
    var connected: AsyncStream<Void> { get }
    /// 关闭（不再自动重连）。
    func close()
}

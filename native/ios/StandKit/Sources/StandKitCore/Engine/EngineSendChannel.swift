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

// MARK: - 渲染/流事件面（B-3）：引擎推帧 → 类型化事件（对齐锚点：AgentStreamPipelines.scala
// textDelta/thinkingDelta/toolStart/toolArgDelta/toolEnd/done；InjectionChannel.scala 注入行；
// SessionService.scala sessionList；WebSocketRoutes.scala attachmentsSaved / streamReset /
// interrupted）。加宽纪律：缺键安全、未知帧不炸（→ .unknown，消费方忽略）。

/// 附件元素（user 行 attachments：引擎实形恰三键 name/type/path；type = "image"|"file"）。
public struct MessageAttachment: Equatable, Sendable {
    public let name: String
    public let kind: String
    public let path: String?

    public init(name: String, kind: String, path: String?) {
        self.name = name
        self.kind = kind
        self.path = path
    }
}

/// dirListing 应答帧（B-9 文件面板数据面；对齐锚点 WsFileOpsHandlers.scala:113-124：
/// 本地成功 {type,path,resolvedPath,entries}；本地错误 {type,error}）。
public struct DirListingFrame: Equatable, Sendable {
    public struct Entry: Equatable, Sendable, Identifiable {
        public let name: String
        /// "dir" | "file"（本地腿 FsOps.scala:127-148 键面）。
        public let kind: String
        public let size: Int64?
        public let broken: Bool?

        public var id: String { name }
        public var isDir: Bool { kind == "dir" }
    }

    public let path: String?
    public let resolvedPath: String?
    public let entries: [Entry]
    /// 非空 = 目录读取失败（路径越界/不可读），entries 为空。
    public let error: String?

    /// 公开构造（超时/发送失败兜底帧由 UI 模块合成——error 非空、entries 空）。
    public init(path: String?, resolvedPath: String?, entries: [Entry], error: String?) {
        self.path = path
        self.resolvedPath = resolvedPath
        self.entries = entries
        self.error = error
    }
}

/// 定时任务（EventTask）wire 镜像（B-10 头部右簇「定时」腿；对齐锚点
/// nebflow/core/eventtask/EventTaskModel.scala `EventTask` + `EventTriggerSpec`
/// Encoder——加宽纪律：可选键全 decodeIfPresent、未知键忽略不炸）。
public struct EventTaskDTO: Equatable, Sendable, Identifiable {
    public struct TriggerSpec: Equatable, Sendable {
        /// "scheduled" | "conditional" | "heartbeat"（EventTaskKind.wire；未知 = 原文）。
        public let type: String
        public let triggerAt: Int64?
        /// wire 键 "repeat"（repeat 是 Swift 关键字——属性名用 repeatInterval 落账）。
        public let repeatInterval: String?
        public let cron: String?

        public init(type: String, triggerAt: Int64?, repeatInterval: String?, cron: String?) {
            self.type = type
            self.triggerAt = triggerAt
            self.repeatInterval = repeatInterval
            self.cron = cron
        }
    }

    public let id: String
    public let title: String
    public let content: String?
    /// "scheduled" | "conditional" | "heartbeat"（缺席 = "-"）。
    public let kind: String
    /// "running" | "paused" | "completed" | "failed"（缺席 = "-"）。
    public let status: String
    public let triggerSpec: TriggerSpec?
    public let nextTriggerAt: Int64?
    public let lastTriggeredAt: Int64?
    public let lastResultSummary: String?
    public let createdAt: Int64?

    public init(
        id: String, title: String, content: String?, kind: String, status: String,
        triggerSpec: TriggerSpec?, nextTriggerAt: Int64?, lastTriggeredAt: Int64?,
        lastResultSummary: String?, createdAt: Int64?
    ) {
        self.id = id
        self.title = title
        self.content = content
        self.kind = kind
        self.status = status
        self.triggerSpec = triggerSpec
        self.nextTriggerAt = nextTriggerAt
        self.lastTriggeredAt = lastTriggeredAt
        self.lastResultSummary = lastResultSummary
        self.createdAt = createdAt
    }

    /// 宽松解码（应答 tasks 数组逐元素；坏元素跳过由调用方 compactMap 收束）。
    public static func decode(_ any: Any?) -> [EventTaskDTO] {
        guard let rows = any as? [Any] else { return [] }
        return rows.compactMap { row -> EventTaskDTO? in
            guard let row = row as? [String: Any], let id = row["id"] as? String else { return nil }
            var spec: TriggerSpec?
            if let s = row["triggerSpec"] as? [String: Any] {
                spec = TriggerSpec(
                    type: (s["type"] as? String) ?? "",
                    triggerAt: Self.int64(s["triggerAt"]),
                    repeatInterval: s["repeat"] as? String,
                    cron: s["cron"] as? String)
            }
            return EventTaskDTO(
                id: id,
                title: (row["title"] as? String) ?? "",
                content: row["content"] as? String,
                kind: (row["kind"] as? String) ?? "-",
                status: (row["status"] as? String) ?? "-",
                triggerSpec: spec,
                nextTriggerAt: Self.int64(row["nextTriggerAt"]),
                lastTriggeredAt: Self.int64(row["lastTriggeredAt"]),
                lastResultSummary: row["lastResultSummary"] as? String,
                createdAt: Self.int64(row["createdAt"]))
        }
    }

    static func int64(_ any: Any?) -> Int64? {
        switch any {
        case let n as Int64: return n
        case let n as Int: return Int64(n)
        case let d as Double: return d == d.rounded() ? Int64(d) : nil
        case let s as String: return Int64(s)
        default: return nil
        }
    }
}

public enum EngineEvent: Equatable, Sendable {
    /// 流式 AI 文本增量（追加到在飞气泡；round/block 为分段标记，缺席 = nil）。
    case textDelta(sessionId: String, delta: String, round: Int?, block: Int?)
    /// 思考流增量（web 面独立 thinking 行）。
    case thinkingDelta(sessionId: String, delta: String)
    /// ask 模式流式增量。
    case askTextDelta(sessionId: String, delta: String)
    /// 工具开始（label = 工具显示名）。
    case toolStart(sessionId: String, label: String)
    /// 工具入参流（toolName + 增量文本）。
    case toolArgDelta(sessionId: String, toolName: String, delta: String)
    /// 工具收口（终卡：label/summary/content/isError[+input]）。
    case toolEnd(sessionId: String, label: String, summary: String, content: String, isError: Bool)
    /// 轮次收口（done：可带 model/finalText）。
    case done(sessionId: String, model: String?, finalText: String?)
    /// 流重置（重试/截断：清在飞文本缓冲）。
    case streamReset(sessionId: String?, reason: String?)
    /// 轮次被中断（未走 done 的收口；UI 按 turn 已结束处理）。
    case interrupted(sessionId: String?)
    /// 注入 user 行（系统/日程/委托/邮件事件广播，全量行：injected=true）。
    case injectedUser(sessionId: String, text: String, source: String?, header: String?)
    /// 会话列表推帧（sessionList：create/delete/rename/fork/switch 时广播；含 activeId）。
    case sessionList(sessions: [SessionSummary], activeId: String?)
    /// 会话未读布尔推帧（sessionUnreadChanged：POST /api/sessions/{id}/read|unread
    /// 后引擎广播，SessionRoutes.scala:444-449；帧面 {type,sessionId,hasUnread:Bool}——
    /// wire 只有布尔，计数是客户端面，B-9 未读数据面按 web botUnread.js 同规则消费）。
    case sessionUnreadChanged(sessionId: String, hasUnread: Bool)
    /// 目录列表应答帧（dirListing：WsFileOpsHandlers.scala:74-128；请求
    /// {type:"listDir",sessionId,path,rootPath?}——sessionId 必带（空 = 引擎静默不回），
    /// path 相对会话根解析且不得越界；entries 行 {name,type:"dir"|"file",size,broken?}，
    /// 本地腿无 mtime）。error 非空 = 该目录读取失败（逐目录诚实呈现）。
    case dirListing(frame: DirListingFrame)
    /// 附件已落盘回执（attachmentsSaved：附件元素 {name,type,path}）。
    case attachmentsSaved(sessionId: String, attachments: [MessageAttachment])
    /// 定时任务列表应答帧（B-10 头部「定时」腿；对齐锚点 WsTasksWorkspaceHandlers.scala:677-695：
    /// 请求 {type:"listEventTasks",sessionId?,botId?} → 应答 {type:"eventTaskList",tasks:[…],botId}。
    /// 宽松解码：坏元素跳过、缺键缺省）。
    case eventTaskList(tasks: [EventTaskDTO])
    /// askUser 卡到站（B-4 作答通道；引擎随行落盘 ⇒ 刷新后镜像行权威呈现；
    /// live 面凭本帧即时触发刷新/通知）。帧面 {type,sessionId,items,requestId?}。
    case askUserCard(sessionId: String, requestId: String?, items: [ParsedAskItem])
    /// askUser 卡收口（B-4；GatewayMain 广播 {type,sessionId,requestId,sourceSession,reason}：
    /// 根撤单 root-withdrew 等；作答收口走落库行 + askUserClosed 双腿，卡面以已答扫描为准）。
    case askUserClosed(sessionId: String, requestId: String?, reason: String?)
    /// 未识别帧（加宽纪律：留名不炸）。
    case unknown(type: String)
}

/// 引擎事件帧解析（纯函数零网络）。收据族（messageDuplicate/messageRecalled/workRefused/
/// error）归 SendFrameFactory——本解析器**不**碰那四种。
public enum EngineEventFrame {

    public static func parse(_ text: String) -> EngineEvent? {
        guard let data = text.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return nil }
        switch obj["type"] as? String {
        case "textDelta":
            guard let sid = obj["sessionId"] as? String else { return nil }
            let delta = (obj["delta"] as? String) ?? ""
            return .textDelta(sessionId: sid, delta: delta,
                              round: Self.int(obj["round"]), block: Self.int(obj["block"]))
        case "thinkingDelta":
            guard let sid = obj["sessionId"] as? String else { return nil }
            return .thinkingDelta(sessionId: sid, delta: (obj["delta"] as? String) ?? "")
        case "askTextDelta":
            guard let sid = obj["sessionId"] as? String else { return nil }
            return .askTextDelta(sessionId: sid, delta: (obj["delta"] as? String) ?? "")
        case "toolStart":
            guard let sid = obj["sessionId"] as? String else { return nil }
            return .toolStart(sessionId: sid, label: (obj["label"] as? String) ?? "")
        case "toolArgDelta":
            guard let sid = obj["sessionId"] as? String, let name = obj["toolName"] as? String else { return nil }
            return .toolArgDelta(sessionId: sid, toolName: name, delta: (obj["delta"] as? String) ?? "")
        case "toolEnd":
            guard let sid = obj["sessionId"] as? String else { return nil }
            return .toolEnd(
                sessionId: sid,
                label: (obj["label"] as? String) ?? "",
                summary: (obj["summary"] as? String) ?? "",
                content: (obj["content"] as? String) ?? "",
                isError: (obj["isError"] as? Bool) ?? false)
        case "done":
            guard let sid = obj["sessionId"] as? String else { return nil }
            return .done(sessionId: sid, model: obj["model"] as? String,
                         finalText: obj["finalText"] as? String)
        case "streamReset":
            let sid = obj["sessionId"] as? String
            return .streamReset(sessionId: sid, reason: obj["reason"] as? String)
        case "interrupted":
            return .interrupted(sessionId: obj["sessionId"] as? String)
        case "user":
            // 注入行广播（InjectionChannel）：injected=true 才是事件面；普通 user 帧不广播，
            // 防御式忽略非注入 user 帧。
            guard (obj["injected"] as? Bool) == true,
                  let sid = obj["sessionId"] as? String else { return nil }
            return .injectedUser(sessionId: sid, text: (obj["text"] as? String) ?? "",
                                 source: obj["source"] as? String, header: obj["header"] as? String)
        case "sessionList":
            let sessions = Self.decodeSessions(obj["sessions"])
            let activeId = obj["activeId"] as? String
            return .sessionList(sessions: sessions, activeId: activeId)
        case "sessionUnreadChanged":
            // 未读布尔帧（B-9）：hasUnread 非布尔（缺席/类型不符）= 帧面不合，忽略
            //（web 同款守卫 messages.js:8840-8846 typeof === 'boolean'）。
            guard let sid = obj["sessionId"] as? String, let unread = obj["hasUnread"] as? Bool
            else { return nil }
            return .sessionUnreadChanged(sessionId: sid, hasUnread: unread)
        case "dirListing":
            // 目录列表应答帧（B-9 文件面板）：entries 行 {name,type,size,broken?}；
            // error 帧（本地腿读取失败）entries 为空、error 带原因。
            let entries = Self.decodeDirEntries(obj["entries"])
            return .dirListing(frame: DirListingFrame(
                path: obj["path"] as? String,
                resolvedPath: obj["resolvedPath"] as? String,
                entries: entries,
                error: obj["error"] as? String))
        case "attachmentsSaved":
            guard let sid = obj["sessionId"] as? String else { return nil }
            let atts = Self.decodeAttachments(obj["attachments"])
            return .attachmentsSaved(sessionId: sid, attachments: atts)
        case "eventTaskList":
            // 定时任务列表应答帧（B-10）：tasks 数组宽松解码（坏元素跳过）。
            return .eventTaskList(tasks: EventTaskDTO.decode(obj["tasks"]))
        case "askUser":
            // askUser 卡到站帧（B-4）：items 复用渲染层 ParsedAskItem 解析（同模块）；
            // sessionId 缺席 = 不可寻址，忽略。items 形态不合 = 空数组（卡面空渲染）。
            guard let sid = obj["sessionId"] as? String else { return nil }
            let rid = (obj["requestId"] as? String).map { $0.trimmingCharacters(in: .whitespaces) }
            return .askUserCard(sessionId: sid,
                                requestId: (rid?.isEmpty == false) ? rid : nil,
                                items: MessageContent.askItems(obj["items"]))
        case "askUserClosed":
            // 卡收口广播（B-4）：根撤单等；缺 sessionId = 无法寻址，忽略。
            guard let sid = obj["sessionId"] as? String else { return nil }
            let rid = obj["requestId"] as? String
            return .askUserClosed(sessionId: sid,
                                  requestId: (rid?.isEmpty == false) ? rid : nil,
                                  reason: obj["reason"] as? String)
        case let t?:
            // 已知收据族不在此（SendFrameFactory 先行）；其余类型留名不炸。
            if t == "messageDuplicate" || t == "messageRecalled" || t == "workRefused" || t == "error" {
                return nil
            }
            return .unknown(type: t)
        default:
            return nil
        }
    }

    /// Int 宽松解（JSON number 可能落 Double/Int/字符串）。
    static func int(_ any: Any?) -> Int? {
        switch any {
        case let n as Int: return n
        case let d as Double: return d == d.rounded() ? Int(d) : nil
        case let s as String: return Int(s)
        default: return nil
        }
    }

    /// sessions 数组 → SessionSummary（逐元素重序列化走既有解码器；坏元素跳过）。
    static func decodeSessions(_ any: Any?) -> [SessionSummary] {
        guard let rows = any as? [[String: Any]] else { return [] }
        let decoder = JSONDecoder()
        return rows.compactMap { row in
            guard JSONSerialization.isValidJSONObject(row),
                  let d = try? JSONSerialization.data(withJSONObject: row) else { return nil }
            return try? decoder.decode(SessionSummary.self, from: d)
        }
    }

    /// 附件元素 {name,type,path}（path 可 null）。
    static func decodeAttachments(_ any: Any?) -> [MessageAttachment] {
        guard let rows = any as? [[String: Any]] else { return [] }
        return rows.map { row in
            MessageAttachment(
                name: (row["name"] as? String) ?? "",
                kind: (row["type"] as? String) ?? "file",
                path: row["path"] as? String)
        }
    }

    /// dirListing entries 行（B-9）：{name,type,size,broken?}——本地腿无 mtime，
    /// size 宽松解（JSON number 可能落 Double）。
    static func decodeDirEntries(_ any: Any?) -> [DirListingFrame.Entry] {
        guard let rows = any as? [[String: Any]] else { return [] }
        return rows.map { row in
            DirListingFrame.Entry(
                name: (row["name"] as? String) ?? "",
                kind: (row["type"] as? String) ?? "file",
                size: int(row["size"]).map(Int64.init),
                broken: row["broken"] as? Bool)
        }
    }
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

    /// 目录列表请求帧（B-9 文件面板取数腿；对齐锚点 WsFileOpsHandlers.scala:85-96：
    /// 键面 {type:"listDir",sessionId,path,device?,ifListDigest?,rootPath?}——
    /// sessionId 必带（空 = 引擎静默不回）；path 相对会话根解析且不得越界；
    /// rootPath 可选覆盖根。device/ifListDigest（远程腿/304 缓存）本批不带）。
    public static func listDir(sessionId: String, path: String, rootPath: String? = nil) -> String {
        var obj: [String: String] = [
            "type": "listDir",
            "sessionId": sessionId,
            "path": path,
        ]
        if let rootPath { obj["rootPath"] = rootPath }
        return Self.encode(obj)
    }

    /// 定时任务列表请求帧（B-10 头部「定时」腿；对齐锚点 WsTasksWorkspaceHandlers.scala:677：
    /// 键面 {type:"listEventTasks",sessionId?,botId?}——sessionId = 请求作用域会话
    /// （web todoStore.js scopeFields 同构：空作用域不带键）。应答经 eventTaskList
    /// 事件帧回流（LiveUpdateEngine 分发），调用方带超时等待。
    public static func listEventTasks(sessionId: String?) -> String {
        var obj: [String: String] = ["type": "listEventTasks"]
        if let sid = sessionId?.trimmingCharacters(in: .whitespaces), !sid.isEmpty {
            obj["sessionId"] = sid
        }
        return Self.encode(obj)
    }

    /// askUser 卡作答帧（B-4 作答通道）。对齐锚点：引擎
    /// `WsSessionChatHandlers.handleAskUserAnswer` 入站键面
    /// `{type:"askUserAnswer", sessionId, answers:[…], requestId}`——answers 逐项 =
    /// 卡面逐题作答（引擎侧 answers.mkString("\n") 拼注入）；requestId 旧卡缺席 =
    /// 空串（引擎 getOrElse("")）；附件腿（/api/askuser/attachments 上传回执）本批不接。
    public static func askUserAnswer(sessionId: String, answers: [String], requestId: String) -> String {
        Self.encodeAny([
            "type": "askUserAnswer",
            "sessionId": sessionId,
            "answers": answers,
            "requestId": requestId,
        ])
    }

    /// 混合值型帧构造（answers 是数组；键序 sortedKeys 与 encode 同律）。
    static func encodeAny(_ obj: [String: Any]) -> String {
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
        else { return "{}" }
        return String(data: data, encoding: .utf8) ?? "{}"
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
    /// 发送 askUser 卡作答帧（B-4 作答通道）。fire-frame 语义：写出成功 ≠ 卡已收口；
    /// 权威面 = 引擎落库的作答行（user 行 answerOf=requestId，刷新收平）。
    func sendAskUserAnswer(sessionId: String, answers: [String], requestId: String) async throws
    /// 撤回该会话最后一条用户消息，等 messageRecalled 应答返回 success。
    /// 同一会话同时只允许一个在飞撤回（后到者等前者）。
    func recallLastUserMessage(sessionId: String) async throws -> Bool
    /// 发送面收据流（messageDuplicate 等）。
    var receipts: AsyncStream<EngineSendReceipt> { get }
    /// 连接建立事件流（每次握手成功 yield；重连补发的触发点）。
    var connected: AsyncStream<Void> { get }
    /// 关闭（不再自动重连）。
    func close()

    // MARK: B-9 事件帧发送（文件树 listDir 取数腿）。必须是协议**要求**——
    // 只写扩展默认时 existential 调用永不落到 EngineWebSocketChannel 的具体实现
    // （B-9 E2E files 腿 "sendEventFrame not supported by this channel" 的根因）。
    /// 发送一条引擎事件帧（如 listDir 请求）。fire-frame 语义：写出成功 ≠ 应答必达。
    func sendEventFrame(_ text: String) async throws
}

/// B-9 面板数据面扩展（文件树 listDir 取数腿）：默认 = 未接（既有测试桩零改动；
/// 真通道覆写）。fire-frame 语义：写出成功 ≠ 应答必达——应答经 dirListing 事件帧
/// 回流（LiveUpdateEngine 分发），调用方带超时等待。
extension EngineSendChannel {
    public func sendEventFrame(_ text: String) async throws {
        throw EngineAPIError.transport("sendEventFrame not supported by this channel")
    }
}

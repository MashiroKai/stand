// 通知路由器（B-4）：消费 live ask 事件流 → 决策（NotificationPlanner）→ 投递
// （LocalNotificationScheduling）。持有幂等键集（App 会话生命周期内去重）；
// 前台态由 App 侧 scenePhase 回写（前台不打扰规则）。
//
// 契约①：决策与路由逻辑在 Core；视图/App 只喂输入（scenePhase、会话名查询）。

import Foundation

@MainActor
@Observable
public final class NotificationRouter {
    public let scheduler: any LocalNotificationScheduling
    /// 已投递幂等键（requestId 或 ask@<sessionId>；planner 同律）。
    public private(set) var notifiedKeys: Set<String> = []
    /// App 前台态（true = 不打扰）。App 壳按 scenePhase 回写。
    public var appIsActive = true
    /// 授权状态读数（bootstrap 后可查）。
    public private(set) var authorized = false

    public init(scheduler: any LocalNotificationScheduling) {
        self.scheduler = scheduler
    }

    /// 启动请求授权（幂等；系统只在首次弹框）。
    public func bootstrap() async {
        authorized = await scheduler.requestAuthorization()
    }

    /// 消费 ask 事件流（App 壳 .task 常驻；posed 决策投递，closed 忽略——
    /// 已投递横幅由用户点按/清除，B-4 不做撤回投递面）。
    public func consume(
        _ events: AsyncStream<AskLiveEvent>,
        titleOf: @Sendable (String) -> String
    ) async {
        for await event in events {
            guard case let .posed(sid, rid, question) = event else { continue }
            let key = NotificationPlanner.dedupKey(requestId: rid, sessionId: sid)
            guard let decision = NotificationPlanner.decisionForAsk(
                sessionId: sid, sessionTitle: titleOf(sid), requestId: rid, question: question,
                appIsActive: appIsActive, alreadyNotified: notifiedKeys)
            else { continue }
            notifiedKeys.insert(key)
            await scheduler.present(decision)
        }
    }

    /// 进详情收横幅（卡面即见）。
    public func clear(sessionId: String) async {
        await scheduler.clear(sessionId: sessionId)
    }
}

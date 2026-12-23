// B-8 桌面精修批：macOS 本地通知真面 + 深链分发单例。
//
// 通知（B-4 决策面复用，零分叉）：NotificationPlanner（Core，单测钉）产出决策 →
// 本类投递 UNUserNotificationCenter（macOS 10.14+ 同一框架；授权框首次弹一次）。
// 横幅点按 → userInfo["deepLink"] → DesktopRuntime.dispatchDeepLink（不走
// LaunchServices 二次路由——直连运行中实例，E2E 直启二进制同样成立）。
//
// 深链（stand://）：路由单点 = DesktopRuntime.dispatchDeepLink（模型 openDeepLink
// / pendingComposerText），三个入口共用：① 通知点按；② .onOpenURL（安装形态
// LaunchServices 路由）；③ E2E env 注入（STANDKIT_E2E_DEEP_LINK，直启形态无法
// 经 LS，同一处理函数保真读数）。读数行 B8LINK（source=…，只记结论不记内容）。
//
// 授权纪律：r.bootstrap() 在壳内 detached Task 里跑（不 await 主流程）——首次
// 授权框永不阻塞 B6BOOT/B6SYNC 计时腿；E2E 离线腿默认 STANDKIT_NOTIFICATIONS=0
// 关闭授权请求（零弹框零打扰），通知腿显式开 1。

import AppKit
import UserNotifications
import StandKitCore
import StandKitUI

/// 桌面运行时单点：模型句柄 + 深链路由（通知点按/onOpenURL/E2E 注入共用）。
@MainActor
final class DesktopRuntime {
    static let shared = DesktopRuntime()
    /// 列表模型（DesktopApp bootstrap 装配；weak 防持有环）。
    weak var listModel: SessionListModel?

    /// 深链路由单点：stand://session/<id> 开详情（已开 = 切换）、stand://compose
    /// 预填撰写。解析失败静默忽略（加宽纪律）。返回 true = 已消费。
    @discardableResult
    func dispatchDeepLink(_ url: URL, source: String) -> Bool {
        guard let link = StandDeepLink.parse(url) else {
            NSLog("B8LINK source=%@ unparsed", source)
            return false
        }
        switch link {
        case let .session(id, _):
            listModel?.openDeepLink(sessionId: id)
            NSLog("B8LINK source=%@ opened=%@", source, id)
        case let .compose(text):
            listModel?.pendingComposerText = text
            listModel?.reload()
            NSLog("B8LINK source=%@ compose len=%d", source, text.count)
        }
        return true
    }
}

/// macOS UN 投递适配器（iOS UNLocalNotificationScheduler 的桌面同构面）。
final class DesktopNotificationScheduler: LocalNotificationScheduling, @unchecked Sendable {
    private let delegate = CenterDelegate()

    init() {
        UNUserNotificationCenter.current().delegate = delegate
    }

    func requestAuthorization() async -> Bool {
        (try? await UNUserNotificationCenter.current()
            .requestAuthorization(options: [.alert, .sound])) ?? false
    }

    func present(_ decision: NotificationDecision) async {
        let content = UNMutableNotificationContent()
        content.title = decision.title
        content.body = decision.body
        content.sound = .default
        content.userInfo = ["deepLink": decision.deepLink, "sessionId": decision.sessionId]
        let request = UNNotificationRequest(
            identifier: decision.identifier, content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }

    func clear(sessionId: String) async {
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        let ids = delivered
            .filter { ($0.request.content.userInfo["sessionId"] as? String) == sessionId }
            .map(\.request.identifier)
        center.removeDeliveredNotifications(withIdentifiers: ids)
        center.removePendingNotificationRequests(withIdentifiers: ids)
    }
}

/// 横幅点按 → 深链（前台也弹横幅：桌面双栏形态下侧栏常显，重点会话仍需提醒；
/// 与「前台不打扰」决策面分层——planner 管投不投，delegate 管到了怎么显示）。
private final class CenterDelegate: NSObject, UNUserNotificationCenterDelegate {
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        if let s = response.notification.request.content.userInfo["deepLink"] as? String,
           let url = URL(string: s) {
            Task { @MainActor in
                DesktopRuntime.shared.dispatchDeepLink(url, source: "notification")
            }
        }
        completionHandler()
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound])
    }
}

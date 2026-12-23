// 本地通知投递抽象（B-4）：决策面（NotificationPlanner）与系统面解耦——
// macOS 宿主单测用桩记录调用；iOS 真面走 UNUserNotificationCenter。
// 推送（APNs）依赖证书面（裁定④免费签名无推送证书）：等证书，本地先行。

import Foundation

public protocol LocalNotificationScheduling: Sendable {
    /// 请求授权（首次弹系统授权框；已决 = 返回现值）。
    func requestAuthorization() async -> Bool
    /// 投递一条本地通知（幂等 identifier：同 id 重投 = 系统替换）。
    func present(_ decision: NotificationDecision) async
    /// 清除该会话的在站通知（进详情 = 卡面即见，横幅收回）。
    func clear(sessionId: String) async
}

#if canImport(UIKit)
import UserNotifications

/// UNUserNotificationCenter 适配器（iOS 真面）。
public final class UNLocalNotificationScheduler: LocalNotificationScheduling, @unchecked Sendable {
    public init() {}

    public func requestAuthorization() async -> Bool {
        (try? await UNUserNotificationCenter.current()
            .requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }

    public func present(_ decision: NotificationDecision) async {
        let content = UNMutableNotificationContent()
        content.title = decision.title
        content.body = decision.body
        content.userInfo = ["deepLink": decision.deepLink, "sessionId": decision.sessionId]
        let request = UNNotificationRequest(
            identifier: decision.identifier, content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }

    public func clear(sessionId: String) async {
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        let ids = delivered
            .filter { ($0.request.content.userInfo["sessionId"] as? String) == sessionId }
            .map(\.request.identifier)
        guard !ids.isEmpty else { return }
        center.removeDeliveredNotifications(withIdentifiers: ids)
    }
}
#endif

/// 记录桩（macOS 宿主单测 / 预览）：投递与清除全记录，授权可编程。
public final class RecordingNotificationScheduler: LocalNotificationScheduling, @unchecked Sendable {
    private let lock = NSLock()
    public private(set) var presented: [NotificationDecision] = []
    public private(set) var cleared: [String] = []
    public var authorizeResult = true

    public init() {}

    public func requestAuthorization() async -> Bool { authorizeResult }

    public func present(_ decision: NotificationDecision) async {
        lock.lock(); defer { lock.unlock() }
        presented.append(decision)
    }

    public func clear(sessionId: String) async {
        lock.lock(); defer { lock.unlock() }
        cleared.append(sessionId)
    }
}

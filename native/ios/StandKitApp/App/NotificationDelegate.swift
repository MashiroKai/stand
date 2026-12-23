// 本地通知系统面（B-4；iOS-only）：UNUserNotificationCenterDelegate——
// ① 前台展示（默认前台不弹横幅；作答卡到站需要横幅可读，返回 .banner）；
// ② 点按响应（userInfo.deepLink → 深链路由，主 App 消费）。

#if os(iOS)
import UIKit
import UserNotifications

final class NotificationDelegate: NSObject, UNUserNotificationCenterDelegate {

    /// 点按/前台收横幅后的深链出口（App 壳装配）。
    var onDeepLink: ((URL) -> Void)?

    /// 前台也展示横幅（作答卡是强交互面）。
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification) async
        -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }

    /// 点按横幅 → 深链路由（stand://session/<id>?ask=<rid>）。
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse) async {
        guard let raw = response.notification.request.content.userInfo["deepLink"] as? String,
              let url = URL(string: raw) else { return }
        onDeepLink?(url)
    }
}
#endif

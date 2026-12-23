// 后台刷新系统面（B-4；iOS-only）：BGTaskScheduler 注册 / 提交 / 执行体。
// 规划逻辑（节流 / 会话预算）在 Core 的 BackgroundRefreshPlanner（单测钉）；
// 本文件只做系统接线。
//
// 模拟器口径：BGAppRefreshTask 的注册与提交在模拟器可运行（日志读数），
// 但系统触发的拉起只在真机语义下可验证——B-5 真机矩阵补跑，缺项登记不静默。

#if os(iOS)
import BackgroundTasks
import Foundation
import StandKitCore
import StandKitUI

enum BackgroundRefresh {
    static let taskIdentifier = "space.mystand.native.refresh"

    /// 注册（App 启动早期一次；BGTaskScheduler 要求 didFinishLaunching 前注册）。
    static func register() {
        BGTaskScheduler.shared.register(
            forTaskWithIdentifier: taskIdentifier, using: nil) { task in
                guard let refresh = task as? BGAppRefreshTask else {
                    task.setTaskCompleted(success: false)
                    return
                }
                handle(refresh)
            }
        NSLog("B4BG registered \(taskIdentifier)")
    }

    /// 提交（进后台时；最早开始 = planner 的 minInterval 节流）。
    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: taskIdentifier)
        request.earliestBeginDate = Date(
            timeIntervalSinceNow: TimeInterval(BackgroundRefreshPlanner.minIntervalMs / 1000))
        do {
            try BGTaskScheduler.shared.submit(request)
            NSLog("B4BG submitted earliest=+\(BackgroundRefreshPlanner.minIntervalMs / 1000)s")
        } catch {
            // 模拟器上常见 submit 失败（系统不可用）——如实记日志，不炸。
            NSLog("B4BG submit failed: \(error)")
        }
    }

    /// 执行体：排下一次 + 只读拉取腿（列表 + top N history）→ setTaskCompleted。
    private static func handle(_ task: BGAppRefreshTask) {
        schedule() // 无论本次成败，续排下一次
        let work = Task { @MainActor () -> Bool in
            guard let model = AppRuntime.shared.listModel else { return false }
            let pulled = await model.backgroundRefreshPull()
            NSLog("B4BG ran pulled=\(pulled)")
            return pulled > 0
        }
        task.expirationHandler = {
            work.cancel()
            NSLog("B4BG expired")
        }
        Task { @MainActor () -> Void in
            let ok = await work.value
            task.setTaskCompleted(success: ok)
        }
    }
}

/// App 运行时装配柄（BGTask 执行体拿不到 SwiftUI 状态树；bootstrap 后共享）。
@MainActor
final class AppRuntime {
    static let shared = AppRuntime()
    var listModel: SessionListModel?
}
#endif

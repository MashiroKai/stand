// 后台刷新规划（B-4 系统能力）：纯逻辑面——BGAppRefreshTask 的最早开始时间与
// 节流决策。系统面（BGTaskScheduler 注册/提交，iOS-only）在 App 壳；本模块
// macOS 宿主单测钉规则。
//
// 引擎语义锚点（B-1）：GET /api/sessions + GET /api/sessions/{id}/history 全只读
// 拉取 → 镜像尾段覆盖。后台刷新 = 同一批只读腿在后台跑（离线先读镜像的镜像新鲜度腿）。

import Foundation

public enum BackgroundRefreshPlanner {

    /// 系统允许的最早重排间隔（BGAppRefreshTask 官方最小节流 ≥ 15 分钟；
    /// 我们自定下限 20 分钟——低于它提交的请求系统大概率丢弃）。
    public static let minIntervalMs: Int64 = 20 * 60 * 1000

    /// 本次刷新应拉取的会话数上限（后台预算：只拉最近更新的头几条）。
    public static let maxSessionsPerRun = 5

    /// 下一次调度：lastRunMs 缺席（从未跑过）= 立即可排；否则 ≥ minInterval 后。
    public static func nextEarliestBeginDateMs(lastRunMs: Int64?, nowMs: Int64) -> Int64 {
        guard let last = lastRunMs else { return nowMs }
        return max(nowMs, last + minIntervalMs)
    }

    /// 本次是否值得提交后台任务（节流：距上次成功 < minInterval = 不提交）。
    public static func shouldSubmit(lastRunMs: Int64?, nowMs: Int64) -> Bool {
        guard let last = lastRunMs else { return true }
        return nowMs - last >= minIntervalMs
    }

    /// 按镜像 updated_at 取前 N 个会话 id（后台预算面；App 壳据此拉 history）。
    public static func topSessionIds(_ sessions: [MirroredSession], limit: Int = maxSessionsPerRun) -> [String] {
        sessions
            .sorted { $0.updatedAtMs > $1.updatedAtMs }
            .prefix(limit)
            .map(\.id)
    }
}

// usage 年度热力图测试（B-11 ②）：web usageDashboard.js 规格的机器判据。
// 覆盖：年窗口（止于今天、起于 52 周前那周的周日；53 列周 × 7 行天，末列未来日
// = nil）、日键本地时区形、costLevel（0/<1e6/<1e7/<1e8/≥1e8 逐档）、hitLevel
// （无缓存数据→0；<25/<50/<75/≥75 → 1..4）、按日取档（缺桶 = 0 档）、
// 取色令牌面（DS.usageCell1..4 与账本/夹具同源——值面对账在 DesignTokenParityTests）。

import XCTest
@testable import StandKitCore
@testable import StandKitUI

/// UsagePanelModel 是 @MainActor——测试类同域。
@MainActor
final class UsageHeatmapTests: XCTestCase {

    private var cal: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.firstWeekday = 1 // 周日为行首（web getDay()==0）
        return c
    }

    private func date(_ y: Int, _ m: Int, _ d: Int) -> Date {
        cal.date(from: DateComponents(year: y, month: m, day: d))!
    }

    // MARK: 窗口与网格

    func testWindowStartsAtSunday52WeeksBack() {
        // 固定「今天」= 2026-12-24（周四）：本周日 = 12-20；格起点 = 52 周前周日 = 2025-12-21。
        let now = date(2026, 12, 24)
        let (gridStart, to) = UsagePanelModel.heatmapWindow(now: now, calendar: cal)
        XCTAssertEqual(cal.component(.weekday, from: gridStart), 1, "格起点必须是周日（行首对齐）")
        XCTAssertEqual(Self.dayString(gridStart, cal), "2025-12-21")
        // to = 排他上界 = 明日零点。
        XCTAssertEqual(Self.dayString(to, cal), "2026-12-25")
    }

    func testGridShape53ColumnsAndFutureCellsNil() {
        let now = date(2026, 12, 24) // 周四 → 本周列 周五/周六 = 未来 = nil
        let grid = UsagePanelModel.heatmapGrid(now: now, calendar: cal)
        XCTAssertEqual(grid.count, 53, "52 整周 + 本周 = 53 列")
        for col in grid { XCTAssertEqual(col.count, 7, "每列 7 天（周日..周六）") }
        XCTAssertEqual(grid[0].compactMap { $0 }.count, 7, "首列全过去")
        // 末列：周日..周四 = 5 天过去，周五/周六 = nil。
        XCTAssertEqual(grid[52].compactMap { $0 }.count, 5)
        XCTAssertNil(grid[52][5])
        XCTAssertNil(grid[52][6])
        // 首格 = 格起点周日。
        XCTAssertEqual(Self.dayString(grid[0][0]!, cal), "2025-12-21")
    }

    func testDayKeyLocalShape() {
        XCTAssertEqual(UsagePanelModel.dayKey(date(2026, 12, 24), calendar: cal), "2026-12-24")
        XCTAssertEqual(UsagePanelModel.dayKey(date(2026, 3, 5), calendar: cal), "2026-03-05")
    }

    // MARK: 分档

    func testCostLevelsMatchWebThresholds() {
        // usageDashboard.js:1076-1082：0 / <1e6 / <1e7 / <1e8 / ≥1e8（值 = 输入+输出）。
        XCTAssertEqual(UsagePanelModel.costLevel(input: 0, output: 0), 0)
        XCTAssertEqual(UsagePanelModel.costLevel(input: 999_999, output: 0), 1)
        XCTAssertEqual(UsagePanelModel.costLevel(input: 500_000, output: 499_999), 1)
        XCTAssertEqual(UsagePanelModel.costLevel(input: 1_000_000, output: 0), 2)
        XCTAssertEqual(UsagePanelModel.costLevel(input: 9_999_999, output: 0), 2)
        XCTAssertEqual(UsagePanelModel.costLevel(input: 10_000_000, output: 0), 3)
        XCTAssertEqual(UsagePanelModel.costLevel(input: 99_999_999, output: 0), 3)
        XCTAssertEqual(UsagePanelModel.costLevel(input: 100_000_000, output: 0), 4)
        XCTAssertEqual(UsagePanelModel.costLevel(input: 30_000_000, output: 90_000_000), 4)
    }

    func testHitLevelsMatchWebThresholds() {
        // usageDashboard.js:1083-1090：无缓存数据→0；命中率 <25/<50/<75/≥75。
        XCTAssertEqual(UsagePanelModel.hitLevel(input: 1000, cacheRead: 0, cacheWrite: 0), 0)
        XCTAssertEqual(UsagePanelModel.hitLevel(input: 0, cacheRead: 500, cacheWrite: 0), 0, "分母零 = 0 档")
        XCTAssertEqual(UsagePanelModel.hitLevel(input: 1000, cacheRead: 100, cacheWrite: 50), 1, "10% → 1")
        XCTAssertEqual(UsagePanelModel.hitLevel(input: 1000, cacheRead: 249, cacheWrite: 0), 1)
        XCTAssertEqual(UsagePanelModel.hitLevel(input: 1000, cacheRead: 250, cacheWrite: 0), 2, "25% → 2")
        XCTAssertEqual(UsagePanelModel.hitLevel(input: 1000, cacheRead: 499, cacheWrite: 0), 2)
        XCTAssertEqual(UsagePanelModel.hitLevel(input: 1000, cacheRead: 500, cacheWrite: 0), 3)
        XCTAssertEqual(UsagePanelModel.hitLevel(input: 1000, cacheRead: 749, cacheWrite: 0), 3)
        XCTAssertEqual(UsagePanelModel.hitLevel(input: 1000, cacheRead: 750, cacheWrite: 0), 4)
    }

    func testLevelForDateReadsBucketByKeyAndDefaultsZero() {
        let model = UsagePanelModel()
        let b = UsageBucketDTO(key: "2026-12-24", count: 3, inputTokens: 2_000_000,
                               outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
                               costEquivalent: nil)
        model.heatmapByDate = ["2026-12-24": b]
        XCTAssertEqual(model.level(for: date(2026, 12, 24), calendar: cal), 2)
        XCTAssertEqual(model.level(for: date(2026, 12, 23), calendar: cal), 0, "缺桶 = 0 档")
        // 模式切换面：同一桶 hit 档无缓存数据 = 0。
        model.heatmapMode = .hit
        XCTAssertEqual(model.level(for: date(2026, 12, 24), calendar: cal), 0)
    }

    private static func dayString(_ d: Date, _ cal: Calendar) -> String {
        let c = cal.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}

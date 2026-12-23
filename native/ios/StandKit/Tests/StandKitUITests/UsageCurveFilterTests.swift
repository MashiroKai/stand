// usage 维度筛选 + 分时曲线测试（B-12 ③）：web usageDashboard.js v1.3 ruling ⑤/③
// 的机器判据。覆盖：rank 键序（costEquivalent 降序）、Top-1 目标、provider_model
// 复合键拆分（provider/model 正交过滤参数）、小时桶解析（引擎 key "YYYY-MM-DDTHH:00"）、
// 24 槽曲线总量与峰值、日键→当日零点 ms、E2E 旋钮夹取（分块秒数 0.5…5 / 收音
// 0…60_000）、点格开关曲线状态机、复合键显示标签。

import XCTest
@testable import StandKitCore
@testable import StandKitUI

/// UsagePanelModel 是 @MainActor——测试类同域。
@MainActor
final class UsageCurveFilterTests: XCTestCase {

    private func bucket(_ key: String, input: Int64 = 0, output: Int64 = 0,
                        cost: Double? = nil) -> UsageBucketDTO {
        UsageBucketDTO(key: key, count: 1, inputTokens: input, outputTokens: output,
                       cacheReadTokens: 0, cacheWriteTokens: 0, costEquivalent: cost)
    }

    // MARK: rank 与 Top-1（web pickTop/rankCache 同域）

    func testRankKeysSortByCostEquivalentDescending() {
        let agg = UsageAggregate(buckets: [
            bucket("a", cost: 3), bucket("b", cost: 10), bucket("c", cost: 1), bucket("d"),
        ])
        XCTAssertEqual(UsagePanelModel.rankKeys(agg), ["b", "a", "c", "d"])
    }

    func testTopKeyPicksHighestOrEmpty() {
        XCTAssertEqual(UsagePanelModel.topKey(UsageAggregate(buckets: [
            bucket("x", cost: 1), bucket("y", cost: 9),
        ])), "y")
        XCTAssertEqual(UsagePanelModel.topKey(UsageAggregate(buckets: [])), "")
    }

    // MARK: provider_model 复合键拆分（web modelKeyToFilter :295 同域）

    func testCompositeKeySplit() {
        XCTAssertEqual(UsagePanelModel.providerOf("openai/gpt-5"), "openai")
        XCTAssertNil(UsagePanelModel.providerOf("unknown/gpt-5"), "unknown 段 = 缺 provider → nil")
        XCTAssertNil(UsagePanelModel.providerOf("bare-name"), "无「/」→ nil")
        XCTAssertEqual(UsagePanelModel.modelNameOf("openai/gpt-5"), "gpt-5")
        XCTAssertEqual(UsagePanelModel.modelNameOf("bare-name"), "bare-name", "无「/」= 整键作模型")
        XCTAssertNil(UsagePanelModel.modelNameOf("p/"), "空模型段 = nil")
        XCTAssertNil(UsagePanelModel.modelNameOf(""))
        XCTAssertEqual(UsagePanelModel.modelFilterOf("openai/gpt-5"), "gpt-5")
    }

    // MARK: 小时桶与分时曲线（web renderCurveBars :1303-1344 同域）

    func testHourKeyParsesEngineShape() {
        XCTAssertEqual(UsagePanelModel.hourKey("2026-12-24T09:00"), 9)
        XCTAssertEqual(UsagePanelModel.hourKey("2026-12-24T00:00"), 0)
        XCTAssertEqual(UsagePanelModel.hourKey("2026-12-24T23:00"), 23)
        XCTAssertNil(UsagePanelModel.hourKey("2026-12-24"), "日键不够长 = nil")
        XCTAssertNil(UsagePanelModel.hourKey(""), "")
    }

    func testCurveTotalsFill24SlotsAndSum() {
        let totals = UsagePanelModel.curveTotals([
            bucket("2026-12-24T09:00", input: 100, output: 50),
            bucket("2026-12-24T09:00", input: 10, output: 0), // 同小时累加
            bucket("2026-12-24T23:00", input: 7, output: 3),
            bucket("2026-12-24", input: 999, output: 999), // 日键桶不进小时槽
        ])
        XCTAssertEqual(totals.count, 24)
        XCTAssertEqual(totals[9], 160)
        XCTAssertEqual(totals[23], 10)
        XCTAssertEqual(totals[0], 0)
        XCTAssertEqual(totals.reduce(0, +), 170)
    }

    func testPeakHourPicksMaxSlot() {
        XCTAssertEqual(UsagePanelModel.peakHour(of: [
            bucket("2026-12-24T08:00", input: 5, output: 0),
            bucket("2026-12-24T21:00", input: 90, output: 10),
        ]).0, 21)
        XCTAssertEqual(UsagePanelModel.peakHour(of: []).1, 0, "无桶 = 峰值 0")
    }

    // MARK: 日键 → 当日零点（loadCurve from/to 窗）

    func testDayStartMsIsLocalMidnight() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let ms = UsagePanelModel.dayStartMs("2026-12-24", calendar: cal)
        XCTAssertNotNil(ms)
        let d = Date(timeIntervalSince1970: Double(ms!) / 1000)
        let c = cal.dateComponents([.year, .month, .day, .hour, .minute], from: d)
        XCTAssertEqual(c.year, 2026)
        XCTAssertEqual(c.month, 12)
        XCTAssertEqual(c.day, 24)
        XCTAssertEqual(c.hour, 0, "必须是当日零点")
        XCTAssertEqual(c.minute, 0)
        XCTAssertNil(UsagePanelModel.dayStartMs("bad-key", calendar: cal))
    }

    // MARK: E2E 旋钮夹取（生产缺省语义不变；解析面在 RecordingsPanelModel）

    func testParseChunkSecondsClamps() {
        XCTAssertEqual(RecordingsPanelModel.parseChunkSeconds(nil), 5)
        XCTAssertEqual(RecordingsPanelModel.parseChunkSeconds(""), 5)
        XCTAssertEqual(RecordingsPanelModel.parseChunkSeconds("junk"), 5)
        XCTAssertEqual(RecordingsPanelModel.parseChunkSeconds("0.1"), 0.5, "下夹 0.5")
        XCTAssertEqual(RecordingsPanelModel.parseChunkSeconds("12"), 5, "上夹 5")
        XCTAssertEqual(RecordingsPanelModel.parseChunkSeconds("1"), 1)
        XCTAssertEqual(RecordingsPanelModel.parseChunkSeconds("2.5"), 2.5)
    }

    func testParseCaptureMsClamps() {
        XCTAssertEqual(RecordingsPanelModel.parseCaptureMs(nil), 0)
        XCTAssertEqual(RecordingsPanelModel.parseCaptureMs("junk"), 0)
        XCTAssertEqual(RecordingsPanelModel.parseCaptureMs("-5"), 0, "负值 = 手动")
        XCTAssertEqual(RecordingsPanelModel.parseCaptureMs("120000"), 60_000, "上夹 60s")
        XCTAssertEqual(RecordingsPanelModel.parseCaptureMs("1600"), 1600)
    }

    // MARK: 点格开关曲线状态机（web 点格载分时面同语义）

    func testSelectCellTogglesCurveDate() {
        let model = UsagePanelModel()
        XCTAssertNil(model.curveDate)
        model.selectCell(dayKey: "2026-12-24")
        XCTAssertEqual(model.curveDate, "2026-12-24")
        model.selectCell(dayKey: "2026-12-23")
        XCTAssertEqual(model.curveDate, "2026-12-23", "换格 = 换日")
        model.selectCell(dayKey: "2026-12-23")
        XCTAssertNil(model.curveDate, "同格再点 = 收起")
    }

    // MARK: 显示标签（usageDashboard.js:287 模型维度行身份同构）

    func testModelOptionLabel() {
        XCTAssertEqual(UsagePanelModelHepler.modelOptionLabel("openai/gpt-5"), "openai · gpt-5")
        XCTAssertEqual(UsagePanelModelHepler.modelOptionLabel("unknown/mistral"), "未知来源 · mistral")
        XCTAssertEqual(UsagePanelModelHepler.modelOptionLabel("bare"), "bare")
    }

    func testHeatDimCasesMatchWebVocabulary() {
        XCTAssertEqual(UsagePanelModel.HeatDim.allCases.map(\.rawValue), ["全部", "模型", "智能体"])
    }
}

/// modelOptionLabel 挂在 UsageOverlayView（视图层静态）；测试经由文件内私有透传
/// 避免 SwiftUI View 命名空间在 XCTest 目标的直接实例化。
@MainActor
enum UsagePanelModelHepler {
    static func modelOptionLabel(_ composite: String) -> String {
        UsageOverlayView.modelOptionLabel(composite)
    }
}

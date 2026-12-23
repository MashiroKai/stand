// 设计令牌对账测试（B-8 · 契约②「设计令牌是长期契约」的机器判据）。
// 夹具 = web 控制台令牌表取值转录（src/main/resources/web/css/design-system.css
// + base.css 亮暗两块 + glass.css 气泡底 + sapphire.css --sapphire），
// 断言 StandKitUI.DS 三本账本（palette/typeLadder/radiusLadder/spacingLadder）
// 与夹具**逐项相等**：名字集合全等（无缺无多）+ 每项值相等。
// 改值流程（与 web css「同步三处」纪律同构）：先改 web 表 → 改夹具 → 改 DS 账本
// → 本测试钉住三处一致。测试只做对账，不猜 web 未定义项（web 没有的档不进账本）。

import XCTest
@testable import StandKitUI

final class DesignTokenParityTests: XCTestCase {

    // MARK: - 夹具（web 取值转录；注释 = web 定义位置）

    private struct Fixture: Decodable {
        struct ColorEntry: Decodable {
            let name: String
            let light: String
            let dark: String?
            /// α 通道（web rgba()/color-mix 洗选档；缺席 = 1）。
            let lightAlpha: Double?
            let darkAlpha: Double?
        }
        struct TypeEntry: Decodable {
            let name: String
            let size: Double
            let weight: Int
        }
        struct MetricEntry: Decodable {
            let name: String
            let value: Double
        }
        let colors: [ColorEntry]
        let type: [TypeEntry]
        let radius: [MetricEntry]
        let spacing: [MetricEntry]
    }

    private static let fixtureJSON = """
    {
      "_source": "web src/main/resources/web/css/{design-system.css,base.css,glass.css,sapphire.css,stand-tokens.css,friends.css} 2026-12-24 取值（返工轮补结构面）",
      "colors": [
        {"name": "accent",          "light": "#07c160", "dark": null,  "_ref": "base.css --color-primary（冻结原绿）"},
        {"name": "accentHover",     "light": "#06ad56", "dark": null,  "_ref": "base.css --color-primary-hover"},
        {"name": "bg",              "light": "#f5f6f8", "dark": "#13161c", "_ref": "base.css --color-bg"},
        {"name": "surface",         "light": "#ffffff", "dark": "#1c1f27", "_ref": "base.css --color-surface"},
        {"name": "text",            "light": "#1b1e26", "dark": "#e8eaed", "_ref": "base.css --color-text"},
        {"name": "textMuted",       "light": "#8b8e96", "dark": "#7b7e88", "_ref": "base.css --color-text-muted"},
        {"name": "textDim",         "light": "#6b6e76", "dark": "#9ba0aa", "_ref": "base.css --color-text-dim"},
        {"name": "frameText",       "light": "#3a3d45", "dark": "#c8cad0", "_ref": "base.css --color-frame-text"},
        {"name": "frameTextBright", "light": "#1b1e26", "dark": "#e8eaed", "_ref": "base.css --color-frame-text-bright"},
        {"name": "frameTextMuted",  "light": "#717379", "dark": "#81838a", "_ref": "base.css --color-frame-text-muted"},
        {"name": "frameTextDim",    "light": "#aaacb3", "dark": "#7b7e88", "_ref": "base.css --color-frame-text-dim"},
        {"name": "border",          "light": "#e0e1e4", "dark": "#282b33", "_ref": "base.css --color-frame-border"},
        {"name": "borderHairline",  "light": "#eeeff1", "dark": "#1c1f27", "_ref": "base.css --color-frame-border-light"},
        {"name": "rowHover",        "light": "#e5e6e9", "dark": "#242730", "_ref": "base.css --color-frame-hover"},
        {"name": "rowActive",       "light": "#d8d9dd", "dark": "#2a2d36", "_ref": "base.css --color-frame-active"},
        {"name": "bubbleUser",      "light": "#95ec69", "dark": null,  "_ref": "base.css --color-bubble-user（双主题同值）"},
        {"name": "bubbleAi",        "light": "#ffffff", "dark": "#1c1f27", "_ref": "base.css --color-bubble-ai"},
        {"name": "bubbleUserInk",   "light": "#1b1e26", "dark": "#12240d", "_ref": "base.css --nf-bub-ours-ink（暗档深墨绿字）"},
        {"name": "injected",        "light": "#5b7fbf", "dark": null,  "_ref": "sapphire.css --sapphire 91 127 191"},
        {"name": "statusError",     "light": "#d64545", "dark": "#f26b6b", "_ref": "base.css --status-error-icon"},
        {"name": "statusWarn",      "light": "#b45309", "dark": "#ffa83c", "_ref": "base.css --status-warn-icon"},
        {"name": "statusSuccess",   "light": "#2e7d32", "dark": "#66bb6a", "_ref": "base.css --status-success-icon"},
        {"name": "avatarBg",        "light": "#eaecf0", "dark": "#2c313d", "_ref": "base.css --avatar-bg（136/267）"},
        {"name": "avatarBorder",    "light": "#dcdfe6", "dark": "#3a404f", "_ref": "base.css --avatar-border（137/268）"},
        {"name": "avatarFg",        "light": "#4b505c", "dark": "#c8cad0", "_ref": "base.css --avatar-fg（138/269）"},
        {"name": "glassFill",       "light": "#ffffff", "dark": "#181c26", "lightAlpha": 0.16, "darkAlpha": 0.16, "_ref": "stand-tokens.css --nf-glass-input-bg（511-512/547-548）"},
        {"name": "glassBorder",     "light": "#ffffff", "dark": "#ffffff", "lightAlpha": 0.35, "darkAlpha": 0.06, "_ref": "stand-tokens.css --nf-hairline-*（464-466：白光 ink，亮 α.35 / 暗 α.06）"},
        {"name": "aiBubbleStroke",  "light": "#000000", "dark": "#ffffff", "lightAlpha": 0.04, "darkAlpha": 0.06, "_ref": "chat.css .bubble.ai 边（2143-2145）"},
        {"name": "etchedBg",        "light": "#000000", "dark": "#ffffff", "lightAlpha": 0.025, "darkAlpha": 0.04, "_ref": "design-system.css --ds-etched-bg（亮逐字 1055-1080；暗档近似登记）"},
        {"name": "rowHoverGlass",   "light": "#ffffff", "dark": "#181c26", "lightAlpha": 1, "darkAlpha": 0.98, "_ref": "stand-tokens.css --glass-control-bg-hover（546/582：#181c26fa）"},
        {"name": "inputBg",         "light": "#f5f6f8", "dark": "#0e1117", "_ref": "base.css --color-frame-input-bg（102/237/347）"},
        {"name": "convPinnedBg",    "light": "#e5e6e9", "dark": "#ffffff", "lightAlpha": 0.58, "darkAlpha": 0.055, "_ref": "friends.css --conv-pinned-bg（734-744：frame-hover 58% 洗选 / white 5.5%）"},
        {"name": "badgeCountBg",    "light": "#07c160", "dark": null,  "_ref": "stand-tokens.css --badge-count-bg（74：= --st-primary）B-9"},
        {"name": "badgeCountFg",    "light": "#ffffff", "dark": null,  "_ref": "stand-tokens.css --badge-count-fg（75）B-9"},
        {"name": "usageCell1",      "light": "#5b7fbf", "dark": "#78a0dc", "lightAlpha": 0.15, "darkAlpha": 0.25, "_ref": "usage.css .ud-cell level-1（255-256/268-269：sapphire α.15 / 暗 α.25）B-11"},
        {"name": "usageCell2",      "light": "#5b7fbf", "dark": "#78a0dc", "lightAlpha": 0.32, "darkAlpha": 0.45, "_ref": "usage.css .ud-cell level-2（257-258/268-269）B-11"},
        {"name": "usageCell3",      "light": "#5b7fbf", "dark": "#78a0dc", "lightAlpha": 0.55, "darkAlpha": 0.68, "_ref": "usage.css .ud-cell level-3（259-260/268-269）B-11"},
        {"name": "usageCell4",      "light": "#5b7fbf", "dark": "#78a0dc", "lightAlpha": 0.85, "darkAlpha": 0.92, "_ref": "usage.css .ud-cell level-4（261-262/268-269）B-11"}
      ],
      "type": [
        {"name": "display",  "size": 20,   "weight": 600, "_ref": "design-system.css --ds-fs-display / --ds-fw-title"},
        {"name": "title",    "size": 15,   "weight": 600, "_ref": "--ds-fs-title"},
        {"name": "subtitle", "size": 14,   "weight": 400, "_ref": "--ds-fs-subtitle"},
        {"name": "body",     "size": 13,   "weight": 400, "_ref": "--ds-fs-body / --ds-fw-body"},
        {"name": "btn",      "size": 12,   "weight": 500, "_ref": "--ds-fs-btn / --ds-fw-btn"},
        {"name": "hint",     "size": 12,   "weight": 400, "_ref": "--ds-fs-hint"},
        {"name": "meta",     "size": 11,   "weight": 400, "_ref": "--ds-fs-meta"},
        {"name": "row",      "size": 13,   "weight": 500, "_ref": "--conv-row-title-fs = --ds-fs-body（213：会话行名实消费；B-8 误钉 --ds-fs-row 13.5，返工轮逐项核对 friends.css .fm-row-name 后纠正）"},
        {"name": "bubble",   "size": 14.5, "weight": 400, "_ref": "--ds-fs-bubble"}
      ],
      "radius": [
        {"name": "badge",  "value": 4,  "_ref": "--ds-radius-badge"},
        {"name": "chip",   "value": 6,  "_ref": "--ds-radius-chip"},
        {"name": "input",  "value": 8,  "_ref": "--ds-radius-input"},
        {"name": "button", "value": 10, "_ref": "--ds-radius-button"},
        {"name": "xl",     "value": 12, "_ref": "--ds-radius-xl"},
        {"name": "cardMd", "value": 14, "_ref": "--ds-radius-card-md"},
        {"name": "cardLg", "value": 16, "_ref": "--ds-radius-card-lg"},
        {"name": "xl2",    "value": 18, "_ref": "--ds-radius-2xl"},
        {"name": "shell",  "value": 20, "_ref": "--ds-radius-shell"}
      ],
      "spacing": [
        {"name": "hair",   "value": 1,  "_ref": "--ds-space-hair（发丝缝）"},
        {"name": "half",   "value": 2,  "_ref": "--ds-space-half"},
        {"name": "s1",     "value": 4,  "_ref": "--ds-space-1"},
        {"name": "small",  "value": 6,  "_ref": "--ds-space-1h（半步件缝）"},
        {"name": "s2",     "value": 8,  "_ref": "--ds-space-2"},
        {"name": "inline", "value": 10, "_ref": "--ds-space-inline-x（10px 例外档）"},
        {"name": "s3",     "value": 12, "_ref": "--ds-space-3"},
        {"name": "s4",     "value": 16, "_ref": "--ds-space-4"},
        {"name": "s5",     "value": 20, "_ref": "--ds-space-5"},
        {"name": "s6",     "value": 24, "_ref": "--ds-space-6"},
        {"name": "s8",     "value": 32, "_ref": "--ds-space-8"}
      ]
    }
    """

    private static let fixture: Fixture = {
        try! JSONDecoder().decode(Fixture.self, from: Data(fixtureJSON.utf8))
    }()

    // MARK: - 逐项对账断言

    func testColorPaletteMatchesWeb() throws {
        let fx = Self.fixture.colors
        XCTAssertFalse(fx.isEmpty)
        let fixtureNames = fx.map(\.name)
        let ledgerNames = DS.palette.map(\.name)
        XCTAssertEqual(Set(fixtureNames), Set(ledgerNames),
                       "色板名集合须全等：夹具缺 \(Set(ledgerNames).subtracting(fixtureNames))，夹具多 \(Set(fixtureNames).subtracting(ledgerNames))")
        for e in fx {
            let t = DS.token(named: e.name)
            XCTAssertEqual(t.light.lowercased(), e.light.lowercased(),
                           "色板 \(e.name) 亮档不符（web \(e.light) vs 原生 \(t.light)）")
            let webDark = (e.dark ?? e.light).lowercased()
            XCTAssertEqual(t.dark.lowercased(), webDark,
                           "色板 \(e.name) 暗档不符（web \(webDark) vs 原生 \(t.dark)）")
            let lightAlpha = e.lightAlpha ?? 1
            XCTAssertEqual(t.lightAlpha, lightAlpha, accuracy: 0.0001,
                           "色板 \(e.name) 亮档 α 不符（web \(lightAlpha) vs 原生 \(t.lightAlpha)）")
            let darkAlpha = e.darkAlpha ?? lightAlpha
            XCTAssertEqual(t.darkAlpha, darkAlpha, accuracy: 0.0001,
                           "色板 \(e.name) 暗档 α 不符（web \(darkAlpha) vs 原生 \(t.darkAlpha)）")
        }
    }

    func testTypeLadderMatchesWeb() throws {
        let fx = Self.fixture.type
        XCTAssertFalse(fx.isEmpty)
        XCTAssertEqual(Set(fx.map(\.name)), Set(DS.typeLadder.map(\.name)),
                       "字阶名集合须全等")
        for e in fx {
            let t = try XCTUnwrap(DS.typeLadder.first { $0.name == e.name })
            XCTAssertEqual(t.size, e.size, "字阶 \(e.name) 字号不符")
            XCTAssertEqual(t.weight, e.weight, "字阶 \(e.name) 字重不符（web 禁 700/300）")
        }
    }

    func testRadiusLadderMatchesWeb() throws {
        let fx = Self.fixture.radius
        XCTAssertFalse(fx.isEmpty)
        XCTAssertEqual(Set(fx.map(\.name)), Set(DS.radiusLadder.map(\.name)),
                       "圆角档名集合须全等（web §⑤ 八档 + 卡片档）")
        for e in fx {
            let t = try XCTUnwrap(DS.radiusLadder.first { $0.name == e.name })
            XCTAssertEqual(t.value, e.value, "圆角 \(e.name) 值不符")
        }
    }

    func testSpacingLadderMatchesWeb() throws {
        let fx = Self.fixture.spacing
        XCTAssertFalse(fx.isEmpty)
        XCTAssertEqual(Set(fx.map(\.name)), Set(DS.spacingLadder.map(\.name)),
                       "间距档名集合须全等（4px 栅格 + 半步例外档）")
        for e in fx {
            let t = try XCTUnwrap(DS.spacingLadder.first { $0.name == e.name })
            XCTAssertEqual(t.value, e.value, "间距 \(e.name) 值不符")
        }
    }

    /// 语义取色符与账本同源：动态色实例比较无意义（NSColor 动态 provider 每次
    /// 构造独立 catalog 实例，Equal 恒假）——同源性在取值层断言（查表不炸 +
    /// 关键值正确），账本与夹具的全等由上面三测钉住。
    func testSemanticAccessorsResolveFromLedger() {
        XCTAssertEqual(DS.token(named: "accent").light.lowercased(), "#07c160")
        XCTAssertEqual(DS.token(named: "bubbleUser").light.lowercased(), "#95ec69")
        XCTAssertEqual(DS.token(named: "statusError").dark.lowercased(), "#f26b6b")
        // 返工轮结构面取值符（玻璃/发丝边/头像槽/置顶行）。
        XCTAssertEqual(DS.token(named: "glassBorder").lightAlpha, 0.35, accuracy: 0.0001)
        XCTAssertEqual(DS.token(named: "glassBorder").darkAlpha, 0.06, accuracy: 0.0001)
        XCTAssertEqual(DS.token(named: "convPinnedBg").darkAlpha, 0.055, accuracy: 0.0001)
        XCTAssertEqual(DS.token(named: "avatarBg").dark.lowercased(), "#2c313d")
        // 半步间距/圆角档可解析（fatal 路径由账本测试兜底）。
        XCTAssertEqual(DS.space(named: "inline"), 10)
        XCTAssertEqual(DS.radius(named: "cardLg"), 16)
        // 动态色可构造（provider 闭包编译面；不比较实例）。
        _ = DS.accent
        _ = DS.bubbleUser
        _ = DS.statusError
    }
}

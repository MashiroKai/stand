// 设计令牌层（B-8 桌面精修批 · 契约②「设计令牌是长期契约」的原生落地面）。
// 单源 = web 控制台 `src/main/resources/web/css/design-system.css`（--ds-* 令牌表）
// + base.css（--color-* 色板两档）+ glass.css（气泡归属方底色）+ sapphire.css
// （--sapphire 通道）。本文件把那份表**逐项镜像**成原生常量：
//   · 色板 palette：亮/暗双档（web :root 与 prefers-color-scheme:dark 两块逐值）；
//   · 字阶 typeLadder：SKILL.md §2 五档 + 会话行/气泡两档（px→pt 同值映射）；
//   · 圆角 radiusLadder：8 档 + 卡片档（web §⑤）；
//   · 间距 spacingLadder：4px 栅格 + 半步例外档（web §④）。
// 对账机器判据 = Tests/StandKitUITests/DesignTokenParityTests.swift：夹具 JSON
// 钉住 web 侧取值，测试断言本账本与夹具逐项相等（改值必须先改 web 表再改夹具
// 再改本文件，三处同步——与 web css 的「同步三处」纪律同构）。
// 动态色：iOS 用 UIColor trait、macOS 用 NSColor appearance 解析亮暗（系统跟随，
// 不自管主题切换——与壳既定形态一致）。

import SwiftUI

public enum DS {

    // MARK: - 色板账本（web 值逐项；source 列 = web 定义行）

    public struct ColorToken: Equatable, Sendable {
        public let name: String
        public let light: String
        public let dark: String
        public init(name: String, light: String, dark: String? = nil) {
            self.name = name
            self.light = light
            self.dark = dark ?? light
        }
    }

    /// 色板账本（单源；视图经下方语义取色符消费，禁再写字面色）。
    public static let palette: [ColorToken] = [
        // 身份/状态绿（base.css :root --color-primary #07c160 冻结；2026-10-30 降级语义）。
        ColorToken(name: "accent", light: "#07c160"),
        ColorToken(name: "accentHover", light: "#06ad56"),
        // 面（base.css --color-bg / --color-surface 亮暗两块）。
        ColorToken(name: "bg", light: "#f5f6f8", dark: "#13161c"),
        ColorToken(name: "surface", light: "#ffffff", dark: "#1c1f27"),
        // 字（base.css --color-text 族；--ds-text 别名层）。
        ColorToken(name: "text", light: "#1b1e26", dark: "#e8eaed"),
        ColorToken(name: "textMuted", light: "#8b8e96", dark: "#7b7e88"),
        ColorToken(name: "textDim", light: "#6b6e76", dark: "#9ba0aa"),
        // 面板框内字（--color-frame-text 族；--ds-text-frame 语义）。
        ColorToken(name: "frameText", light: "#3a3d45", dark: "#c8cad0"),
        ColorToken(name: "frameTextBright", light: "#1b1e26", dark: "#e8eaed"),
        ColorToken(name: "frameTextMuted", light: "#717379", dark: "#81838a"),
        ColorToken(name: "frameTextDim", light: "#aaacb3", dark: "#7b7e88"),
        // 描边（--color-frame-border / -light）。
        ColorToken(name: "border", light: "#e0e1e4", dark: "#282b33"),
        ColorToken(name: "borderHairline", light: "#eeeff1", dark: "#1c1f27"),
        // 侧栏行态（--color-frame-hover / -active）。
        ColorToken(name: "rowHover", light: "#e5e6e9", dark: "#242730"),
        ColorToken(name: "rowActive", light: "#d8d9dd", dark: "#2a2d36"),
        // 气泡归属方底色单点（glass.css --nf-bub-*；base.css --color-bubble-user/ai）。
        ColorToken(name: "bubbleUser", light: "#95ec69"),
        ColorToken(name: "bubbleAi", light: "#ffffff", dark: "#1c1f27"),
        ColorToken(name: "bubbleUserInk", light: "#1b1e26", dark: "#12240d"),
        // 注入行 sapphire 通道（sapphire.css --sapphire 91 127 191；chat.css 注入面 α 0.12 由消费点组合）。
        ColorToken(name: "injected", light: "#5b7fbf"),
        // 状态双档（base.css --status-*-icon 亮暗两块）。
        ColorToken(name: "statusError", light: "#d64545", dark: "#f26b6b"),
        ColorToken(name: "statusWarn", light: "#b45309", dark: "#ffa83c"),
        ColorToken(name: "statusSuccess", light: "#2e7d32", dark: "#66bb6a"),
    ]

    private static let paletteByName: [String: ColorToken] =
        Dictionary(palette.map { ($0.name, $0) }, uniquingKeysWith: { a, _ in a })

    /// 账本查色（名字不在账本 = 编程错误，直接 fatalError——对账测试同时钉全集）。
    public static func token(named name: String) -> ColorToken {
        guard let t = paletteByName[name] else {
            fatalError("DS: 未知色板令牌 \(name)（账本外禁写色）")
        }
        return t
    }

    // MARK: - 语义取色符（视图消费面）

    public static let accent = color(token(named: "accent"))
    public static let bg = color(token(named: "bg"))
    public static let surface = color(token(named: "surface"))
    public static let text = color(token(named: "text"))
    public static let textMuted = color(token(named: "textMuted"))
    public static let frameText = color(token(named: "frameText"))
    public static let frameTextBright = color(token(named: "frameTextBright"))
    public static let frameTextMuted = color(token(named: "frameTextMuted"))
    public static let border = color(token(named: "border"))
    public static let borderHairline = color(token(named: "borderHairline"))
    public static let rowHover = color(token(named: "rowHover"))
    public static let rowActive = color(token(named: "rowActive"))
    public static let bubbleUser = color(token(named: "bubbleUser"))
    public static let bubbleAi = color(token(named: "bubbleAi"))
    public static let bubbleUserInk = color(token(named: "bubbleUserInk"))
    public static let injected = color(token(named: "injected"))
    public static let statusError = color(token(named: "statusError"))
    public static let statusWarn = color(token(named: "statusWarn"))
    public static let statusSuccess = color(token(named: "statusSuccess"))

    /// 注入行底（chat.css --nf-bub-injected-bg = sapphire / 0.12）。
    public static var injectedBg: Color { injected.opacity(0.12) }

    // MARK: - 字阶账本（design-system.css §②；size px→pt 同值，weight = web 关键字）

    public struct FontToken: Equatable, Sendable {
        public let name: String
        public let size: Double
        /// web font-weight 数值（400/500/600；规范禁 700/300）。
        public let weight: Int
        public init(name: String, size: Double, weight: Int) {
            self.name = name
            self.size = size
            self.weight = weight
        }
    }

    public static let typeLadder: [FontToken] = [
        FontToken(name: "display", size: 20, weight: 600),   // 页面级大标题（-0.01em 字距在 font(named:) 落）
        FontToken(name: "title", size: 15, weight: 600),     // 面板标题
        FontToken(name: "subtitle", size: 14, weight: 400),  // 次级正文
        FontToken(name: "body", size: 13, weight: 400),      // 正文/表单/工具卡
        FontToken(name: "btn", size: 12, weight: 500),       // 按钮
        FontToken(name: "hint", size: 12, weight: 400),      // hint/caption
        FontToken(name: "meta", size: 11, weight: 400),      // meta/徽标/时间
        FontToken(name: "row", size: 13.5, weight: 500),     // 会话行主文案（--ds-fs-row + --conv-row-title-fw）
        FontToken(name: "bubble", size: 14.5, weight: 400),  // 主对话气泡（--ds-fs-bubble）
    ]

    private static let typeByName: [String: FontToken] =
        Dictionary(typeLadder.map { ($0.name, $0) }, uniquingKeysWith: { a, _ in a })

    public static func font(named name: String) -> Font {
        guard let t = typeByName[name] else {
            fatalError("DS: 未知字阶令牌 \(name)")
        }
        // web --ds-ls-display -0.01em 的 display 字距不在 Font 层落（Font 无 tracking
        // 成员；View.tracking 属视图修饰符）——display 消费点如需字距自行加
        // .tracking(-0.2)，此处不做半套映射（偏差登记回执）。
        return Font.system(size: t.size).weight(webWeight(t.weight))
    }

    private static func webWeight(_ w: Int) -> Font.Weight {
        switch w {
        case 500: return .medium
        case 600: return .semibold
        default: return .regular
        }
    }

    // MARK: - 圆角账本（design-system.css §⑤ 八档 + 卡片档；禁档外值）

    public struct MetricToken: Equatable, Sendable {
        public let name: String
        public let value: Double
        public init(name: String, value: Double) {
            self.name = name
            self.value = value
        }
    }

    public static let radiusLadder: [MetricToken] = [
        MetricToken(name: "badge", value: 4),
        MetricToken(name: "chip", value: 6),
        MetricToken(name: "input", value: 8),
        MetricToken(name: "button", value: 10),
        MetricToken(name: "xl", value: 12),
        MetricToken(name: "cardMd", value: 14),
        MetricToken(name: "cardLg", value: 16),
        MetricToken(name: "xl2", value: 18),
        MetricToken(name: "shell", value: 20),
    ]

    public static func radius(named name: String) -> CGFloat {
        guard let t = radiusLadder.first(where: { $0.name == name }) else {
            fatalError("DS: 未知圆角档 \(name)")
        }
        return CGFloat(t.value)
    }

    // MARK: - 间距账本（design-system.css §④ 4px 栅格 + 半步例外档）

    public static let spacingLadder: [MetricToken] = [
        MetricToken(name: "hair", value: 1),
        MetricToken(name: "half", value: 2),
        MetricToken(name: "s1", value: 4),
        MetricToken(name: "small", value: 6),
        MetricToken(name: "s2", value: 8),
        MetricToken(name: "inline", value: 10),
        MetricToken(name: "s3", value: 12),
        MetricToken(name: "s4", value: 16),
        MetricToken(name: "s5", value: 20),
        MetricToken(name: "s6", value: 24),
        MetricToken(name: "s8", value: 32),
    ]

    public static func space(named name: String) -> CGFloat {
        guard let t = spacingLadder.first(where: { $0.name == name }) else {
            fatalError("DS: 未知间距档 \(name)")
        }
        return CGFloat(t.value)
    }

    // MARK: - 动态色构造（iOS trait / macOS appearance；平台色从 hex 直构——
    // Color→NSColor 非公开 API，不能借道 SwiftUI Color）

    public static func color(_ token: ColorToken) -> Color {
        if token.light.caseInsensitiveCompare(token.dark) == .orderedSame {
            return Color(hex: token.light)
        }
        #if canImport(UIKit)
        return Color(uiColor: UIColor { trait in
            rgb(trait.userInterfaceStyle == .dark ? token.dark : token.light)
        })
        #elseif canImport(AppKit)
        return Color(nsColor: NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            return rgb(isDark ? token.dark : token.light)
        })
        #else
        return Color(hex: token.light)
        #endif
    }

    /// #rrggbb → 平台色（动态 provider 内用；alpha 恒 1，洗选透明度在消费点 .opacity）。
    #if canImport(UIKit)
    static func rgb(_ hex: String) -> UIColor {
        let v = hexValue(hex)
        return UIColor(red: CGFloat((v >> 16) & 0xff) / 255,
                       green: CGFloat((v >> 8) & 0xff) / 255,
                       blue: CGFloat(v & 0xff) / 255, alpha: 1)
    }
    #elseif canImport(AppKit)
    static func rgb(_ hex: String) -> NSColor {
        let v = hexValue(hex)
        return NSColor(srgbRed: CGFloat((v >> 16) & 0xff) / 255,
                       green: CGFloat((v >> 8) & 0xff) / 255,
                       blue: CGFloat(v & 0xff) / 255, alpha: 1)
    }
    #endif

    private static func hexValue(_ hex: String) -> UInt32 {
        var s = hex.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let v = UInt32(s, radix: 16) else {
            fatalError("DS: 非法色值 \(hex)（须 #rrggbb）")
        }
        return v
    }
}

// MARK: - #rrggbb → Color（账本专用；解析失败 fatal——夹具测试兜住拼错）

extension Color {
    init(hex: String) {
        var s = hex.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let v = UInt32(s, radix: 16) else {
            fatalError("DS: 非法色值 \(hex)（须 #rrggbb）")
        }
        self.init(
            .sRGB,
            red: Double((v >> 16) & 0xff) / 255,
            green: Double((v >> 8) & 0xff) / 255,
            blue: Double(v & 0xff) / 255,
            opacity: 1)
    }
}

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

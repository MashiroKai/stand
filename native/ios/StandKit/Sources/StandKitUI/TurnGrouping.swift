// 回合分组与过程行折叠计划（B-10 ①）：web turnGroup.js v2「减压模型」的原生
// 复刻——纯函数计划器（行序不动，折叠是渲染层变换；turnGroup.js:6-75 头注同构）。
// 规格源 = src/main/resources/web/js/turnGroup.js + chat.css .turn-header/.nf-tucked
// （2026-12-24 逐项提取，file:line 引证见 vault 回执）：
//   · 折叠集 = 思考行 + 工具卡行 ONLY（turnGroup.js:146-149 isTuckableRow；
//     bgwait 组原生无对应行——偏差登记回执）；AI 正文行 / 卡片交付物 / 注入泡 /
//     选项卡 / 权限卡 / ask / agent / 系统行保持可见（2026-09-05 裁定）。
//     原生 ai 行 thinking 内嵌于 rawJSON——计划器把 ai 行拆成 思考子行（可折叠）+
//     正文子行（可见），即 web 的渲染层拆分同构。
//   · 摘要行 = 回合顶 persistent bar：segments = [✻ 字句, 型号, 工具 N 次,
//     读写 K 文件]（turnGroup.js:212-219 headerSegments；2026-10-31 瘦身批——
//     思考 Ns 段不上摘要行）；段间 ' · '，折行只落分隔处，长文不截断。
//   · 终态判据 = writer 戳 rawJSON.terminal==true（回放渲染器 data-nf-turn-terminal
//     同源）优先；旧行无戳回落 done 徽章启发 = ai 行 durationMs>0
//     （turnGroup.js:846-888 summarizeSegment 两判据 + :897-914 findTerminalRow /
//     findDoneBadge）。
//   · 无终态且混合行 → 中性摘要行（无 ✻ 成功句，只有过程事实）+ 折叠
//     （2026-11-04 过程泄漏修复批 summarizeUnconfirmed：默认态不漏明细、明细可点开，
//     不编造成败）；无终态且全可折行 → 平铺不立行（E6 启发面 turnGroup.js:873）。
//   · 回合边界 = 非注入 user 行；插话行（rawJSON.midTurn==true 落盘）不是轮起点
//     （2026-11-02 tool-card-leak 批 + 旧行时间戳蕴含推断 turnGroup.js:773-798）；
//     作答行（rawJSON.answerOf 非空）仅当上一段已终态才是轮起点
//     （turnGroup.js:130-142 三令之②——native 简化：上一段含 terminal 即 settled，
//     「未答 ask 卡在场」细分面偏差登记回执）；注入行仅当当前段已终态才劈段
//     （turnGroup.js:823-827 #403 history side）。
//   · 数字口径（turnGroup.js:156-198）：工具 = tool 行数；读写文件 = 工具 input
//     JSON 的 file_path/path/notebook_path/filePath 去重（字符串或字符串数组）。
//   · 折叠/展开无动画（2026-09-06 作者反馈「动画太卡顿」动画层全摘）。
//   · ✻ 字句池 = web pickThinkingPhrase zh 池 19 条逐字（durationBadges.js:45 +
//     locales/zh-CN.js think.0-18）；web seed = 徽章随机/native = 终态徽章行
//     timestamp 稳定化（刷新同形——web 重放逐次随机，偏差登记回执）。
// 状态契约：plan 为纯函数输出；展开态（expandedTurns）由视图持有（@State），
// 默认 = 折叠（web turnState='done' 出生态）。

import Foundation
import StandKitCore

/// 回合摘要行（web .turn-header 数据面）。
public struct TurnHeader: Equatable, Sendable {
    public let turnKey: String
    /// 段文案序列（✻ 字句 / 型号 / 工具 N 次 / 读写 K 文件；缺席段已略）。
    public let segments: [String]
    /// 中性摘要行（无终态判据段；data-nf-turn-unconfirmed 同语义）。
    public let unconfirmed: Bool

    public init(turnKey: String, segments: [String], unconfirmed: Bool) {
        self.turnKey = turnKey
        self.segments = segments
        self.unconfirmed = unconfirmed
    }
}

/// 渲染计划元素（消息行序不动；折叠只改 tucked 标）。
public struct TurnPlanElement: Identifiable, Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        /// 回合摘要行。
        case header
        /// 原样行（MessageRowView 分发）。
        case row
        /// ai 行思考子行（可折叠；web thinking-row 同位）。
        case aiThinking
        /// ai 行正文子行（可见；meta 药丸 + 复制钮在此）。
        case aiText
    }

    public let id: String
    public let kind: Kind
    public let message: MirroredMessage?
    public let header: TurnHeader?
    /// true = 折叠态隐藏（web .nf-tucked：max-height 0 全隐）。
    public let tucked: Bool

    public init(id: String, kind: Kind, message: MirroredMessage?, header: TurnHeader?, tucked: Bool) {
        self.id = id
        self.kind = kind
        self.message = message
        self.header = header
        self.tucked = tucked
    }
}

public enum TurnGrouping {

    // MARK: ✻ 字句池（web locales/zh-CN.js think.0-18 逐字；{d} = 时长）

    static let thinkPhrases: [String] = [
        "数着星星数了 {d}",
        "沉在银河里，{d} 都没回过神",
        "抬头看了会儿宇宙，{d} 就这么溜走了",
        "对着深空发了 {d} 的呆",
        "淋了一场星雨，仰头呆了 {d}",
        "听着银河哼歌，走了 {d}",
        "从这颗星逛到那颗星，溜达了 {d}",
        "在银河写了首诗，花了 {d}",
        "没什么方向地飘了 {d}",
        "躺在星云里看星星，躺了 {d}",
        "许愿瓶顺着一道光，漂了 {d}",
        "买了张去星辰的车票，{d} 到站",
        "搭着星星转圈圈，转了 {d}",
        "抓了一把星星，{d} 不知不觉就过了",
        "在星云里兜兜转转，{d} 找着了方向",
        "银河倒挂在天上，愣愣看了 {d}",
        "追着光飞了 {d}，忘了回头",
        "流星划过夜空，{d} 就不见了",
        "乘风掠过几片星云，飞了 {d}",
    ]

    /// 取词（web pickFromPool：seed 环形取模；native seed = 徽章行 timestamp 稳定化）。
    static func pickPhrase(durationMs: Int64, seed: Int64) -> String? {
        guard durationMs > 0 else { return nil }
        let idx = Int(((seed % Int64(thinkPhrases.count)) + Int64(thinkPhrases.count))
            % Int64(thinkPhrases.count))
        guard let d = formatDuration(durationMs) else { return nil }
        return "✻ " + thinkPhrases[idx].replacingOccurrences(of: "{d}", with: d)
    }

    // MARK: 行面读取（rawJSON 单点解析；加宽纪律：缺键缺省、坏 JSON 缺省）

    static func json(_ m: MirroredMessage) -> [String: Any] {
        guard let data = m.rawJSON.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return [:] }
        return obj
    }

    static func isInjected(_ m: MirroredMessage) -> Bool {
        guard m.type == "user" else { return false }
        return (json(m)["injected"] as? Bool) == true
    }

    /// 插话行（后端 midTurn=true 落盘；旧行靠时间戳蕴含推断——见 plan()）。
    static func isMidTurn(_ m: MirroredMessage) -> Bool {
        guard m.type == "user" else { return false }
        return (json(m)["midTurn"] as? Bool) == true
    }

    /// 作答行（user 行 answerOf 非空）。
    static func answerOf(_ m: MirroredMessage) -> String? {
        guard m.type == "user" else { return nil }
        let v = json(m)["answerOf"] as? String
        return (v?.isEmpty == false) ? v : nil
    }

    /// writer 终态戳（ai/tool 行 terminal==true；回放渲染器 data-nf-turn-terminal 同源）。
    static func isTerminal(_ m: MirroredMessage) -> Bool {
        guard m.type == "ai" || m.type == "tool" else { return false }
        return (json(m)["terminal"] as? Bool) == true
    }

    /// ai 行 done 徽章启发（web findDoneBadge：duration 徽章携 phrase；native =
    /// durationMs>0 的 ai 行——纯复制 footer 无 duration 不算）。
    static func doneBadge(_ m: MirroredMessage) -> Int64? {
        guard m.type == "ai" else { return nil }
        guard let d = int64Value(json(m)["durationMs"]), d > 0 else { return nil }
        return d
    }

    /// Int64 宽松解（JSON number 可能落 Int/Double/字符串）。
    static func int64Value(_ any: Any?) -> Int64? {
        switch any {
        case let n as Int64: return n
        case let n as Int: return Int64(n)
        case let d as Double: return d == d.rounded() ? Int64(d) : nil
        case let s as String: return Int64(s)
        default: return nil
        }
    }

    /// ai/ask 行型号（rawJSON.model 非空）。
    static func modelOf(_ m: MirroredMessage) -> String? {
        let v = json(m)["model"] as? String
        return (v?.isEmpty == false) ? v : nil
    }

    /// 该 ai 行拆分面：思考子行（thinking 非空）+ 正文子行（text 非空或流式）。
    static func aiThinking(_ m: MirroredMessage) -> String? {
        guard m.type == "ai" else { return nil }
        let t = json(m)["thinking"] as? String
        return (t?.isEmpty == false) ? t : nil
    }

    /// 工具行 input 里的文件路径键面（turnGroup.js:156 FILE_PATH_KEYS）。
    static let filePathKeys = ["file_path", "path", "notebook_path", "filePath"]

    /// 段统计（web computeTurnStats）：工具数 + 去重文件路径数。
    static func turnStats(_ seg: [MirroredMessage]) -> (tools: Int, files: Int) {
        var tools = 0
        var files = Set<String>()
        for m in seg where m.type == "tool" {
            tools += 1
            guard let raw = json(m)["input"] as? String,
                  let data = raw.data(using: .utf8),
                  let inp = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            else { continue }
            for k in filePathKeys { statPaths(inp[k], into: &files) }
        }
        return (tools, files.count)
    }

    /// 单个统计路径值：非空字符串或字符串数组（Pop 批面 turnGroup.js:160-163）。
    static func statPaths(_ v: Any?, into out: inout Set<String>) {
        switch v {
        case let s as String:
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { out.insert(t) }
        case let arr as [Any]:
            for x in arr { statPaths(x, into: &out) }
        default:
            break
        }
    }

    /// 摘要段序列（web headerSegments：phrase/model/工具/文件；缺席段略）。
    static func headerSegments(phrase: String?, model: String?, tools: Int, files: Int) -> [String] {
        var parts: [String] = []
        if let phrase, !phrase.isEmpty { parts.append(phrase) }
        if let model, !model.isEmpty { parts.append(model) }
        if tools > 0 { parts.append(tools == 1 ? "工具 1 次" : "工具 \(tools) 次") }
        if files > 0 { parts.append("读写 \(files) 文件") }
        return parts
    }

    /// 段内「全可折」判据（web E6：seg.some(r => !isTuckableRow(r)) 取反）——
    /// tool 行 = 可折；ai 行仅思考无正文 = 可折；其余（user/ask/卡片/注入/有正文
    /// 的 ai/系统/agent）= 不可折。
    static func isAllTuckable(_ seg: [MirroredMessage]) -> Bool {
        seg.allSatisfy { m in
            if m.type == "tool" { return true }
            if m.type == "ai" { return aiThinking(m) != nil && m.text.isEmpty }
            return false
        }
    }

    // MARK: 边界判据

    /// 非注入 user 行是否轮起点（web isNonInjectedUserRow：插话行否；作答行条件化
    /// ——上一段 settled（含 terminal）才开轮；普通输入无条件开轮）。
    static func isBoundary(_ m: MirroredMessage, priorSettled: Bool) -> Bool {
        guard m.type == "user", !isInjected(m) else { return false }
        if isMidTurn(m) { return false }
        guard let rid = answerOf(m), !rid.isEmpty else { return true }
        return priorSettled
    }

    /// 旧行插话推断（turnGroup.js:773-798 markInferredMidTurnRows 四判据）：
    /// ①普通 user 行 ②有 timestamp T ③向下最近 terminal 行带 durationMs D、ts E，
    /// T ∈ (E−D, E] ④紧邻上方是非终态过程行。
    static func isInferredMidTurn(_ rows: [MirroredMessage], _ i: Int) -> Bool {
        let m = rows[i]
        guard m.type == "user", !isInjected(m), answerOf(m) == nil, !isMidTurn(m) else { return false }
        let t = m.timestampMs
        guard t > 0 else { return false }
        var term: MirroredMessage?
        for j in (i + 1)..<rows.count {
            let k = rows[j]
            if k.type == "user", !isInjected(k) { break } // 下一开轮行 = 窗口外
            if isTerminal(k) { term = k; break }
        }
        guard let termRow = term else { return false }
        guard let d = int64Value(json(termRow)["durationMs"]), d > 0,
              termRow.timestampMs > 0
        else { return false }
        let end = termRow.timestampMs
        guard t > end - d && t <= end else { return false }
        guard i > 0 else { return false }
        let prev = rows[i - 1]
        let prevIsProcess = prev.type == "ai" || prev.type == "tool"
        return prevIsProcess && !isTerminal(prev)
    }

    // MARK: 计划器主入口

    /// 显示窗行序（seq ASC）→ 渲染计划（摘要行插入回合顶；可折行按展开态打 tucked）。
    public static func plan(messages: [MirroredMessage], expandedTurns: Set<String>) -> [TurnPlanElement] {
        guard !messages.isEmpty else { return [] }
        // ① 分段（边界 = 上述判据；web buildTurnSummariesForHistory flush 序同构）。
        var segments: [[MirroredMessage]] = []
        var segStart = 0
        func flush(_ end: Int) {
            guard end > segStart else { return }
            segments.append(Array(messages[segStart..<end]))
        }
        for i in 0..<messages.count {
            let m = messages[i]
            let prior = Array(messages[segStart..<i])
            let priorSettled = prior.contains { isTerminal($0) || doneBadge($0) != nil }
            if isBoundary(m, priorSettled: priorSettled), !isInferredMidTurn(messages, i) {
                flush(i)
                segStart = i + 1
                continue
            }
            // 注入行劈段：当前段已终态才劈（#403 history side）。
            if isInjected(m), priorSettled {
                flush(i)
                segStart = i
                continue
            }
        }
        flush(messages.count)

        // ② 逐段出计划（summarizeSegment/summarizeUnconfirmed 同构）。
        var out: [TurnPlanElement] = []
        for seg in segments {
            guard let first = seg.first else { continue }
            let key = "turn:" + first.id
            let stats = turnStats(seg)
            let termRow = seg.last { isTerminal($0) }
            let badgeRow = seg.last { doneBadge($0) != nil }
            // 可折子元素数（思考子行 + tool 行）——零 = 不立摘要行（E5）。
            let tuckableCount = seg.reduce(0) { n, m in
                n + (m.type == "tool" ? 1 : (m.type == "ai" && aiThinking(m) != nil ? 1 : 0))
            }
            var header: TurnHeader?
            if tuckableCount > 0 {
                if termRow == nil && badgeRow == nil {
                    // 无终态段（失败收尾/异常中断/旧转录无判据）：中性摘要行
                    // （无 ✻ 成功句、无型号——只过程事实）+ 折叠（2026-11-04 批）。
                    header = TurnHeader(turnKey: key,
                                        segments: headerSegments(phrase: nil, model: nil,
                                                                 tools: stats.tools, files: stats.files),
                                        unconfirmed: true)
                } else if termRow == nil && isAllTuckable(seg) {
                    // E6 启发面：有徽章但全可折（不确定的旧读）→ 平铺不立行。
                    header = nil
                } else {
                    // 已确认轮：✻ 字句 + 型号 + 过程事实（字句只来自 done 徽章行）。
                    let badge = badgeRow!
                    let d = doneBadge(badge) ?? 0
                    let phrase = pickPhrase(durationMs: d, seed: badge.timestampMs)
                    let model = modelOf(badge) ?? termRow.flatMap { modelOf($0) }
                    header = TurnHeader(turnKey: key,
                                        segments: headerSegments(phrase: phrase, model: model,
                                                                 tools: stats.tools, files: stats.files),
                                        unconfirmed: false)
                }
            }
            let expanded = header != nil && expandedTurns.contains(key)
            if let header {
                out.append(TurnPlanElement(id: "hdr:" + key, kind: .header,
                                           message: nil, header: header, tucked: false))
            }
            for m in seg {
                if m.type == "ai", aiThinking(m) != nil {
                    out.append(TurnPlanElement(id: m.id + ":think", kind: .aiThinking,
                                               message: m, header: nil, tucked: !expanded))
                }
                let isTextRow = m.type != "ai" || !m.text.isEmpty
                if isTextRow {
                    // 折叠集 = tool 行（+ 思考子行上面已出）；其余行永可见。
                    let tuckThis = (m.type == "tool") ? !expanded : false
                    out.append(TurnPlanElement(id: m.id, kind: m.type == "ai" ? .aiText : .row,
                                               message: m, header: nil, tucked: tuckThis))
                }
            }
        }
        return out
    }
}

// E2E 种子脚手架（B-3）：simctl 无法注入点按/触控——环境变量驱动的镜像种子与
// live 注入（B-1/B-2 既有 STANDKIT_E2E_* 模式的加法扩展；缺席 = 零开销）。
// 种子只写本地镜像（离线原点），不触引擎；渲染样例行 = 引擎 wire 实形（协议.scala
// Encoder 键面照抄），兼作渲染快照的「活的夹具」。

import Foundation
import StandKitCore

enum E2ESeed {

    /// STANDKIT_E2E_RENDER_SEED=1：种一个「B-3 渲染样例」会话——每个主流类型一行
    /// （user 文本 / user 带图附件+引用 / ai markdown / tool 成 / tool 败 / ask 已答 /
    /// askUser 已答（answerOf 行在场）/ agent / askPermission / system / mcpCard /
    /// 注入 user 行）。
    static func renderSeedIfRequested(_ env: [String: String], mirror: SessionMirror) -> String? {
        guard env["STANDKIT_E2E_RENDER_SEED"] == "1" else { return nil }
        let sid = "e2e-render-seed"
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let summary = SessionSummary(
            id: sid, name: "B-3 渲染样例", createdAt: now, updatedAt: now, hasUnread: false,
            safetyMode: "confirm-edits")
        try? mirror.upsertSessions([summary])

        let rows: [String] = [
            // 1 user 文本
            #"{"type":"user","text":"帮我把长会话滚动跑一遍性能预算","timestamp":\#(now - 900_000),"attachments":[]}"#,
            // 2 user 带图片附件 + 引用（缩略腿：path 指引擎侧不存在文件 → 占位如实降级）
            #"{"type":"user","text":"引用一下上轮的结论，再看看这张截图","timestamp":\#(now - 800_000),"attachments":[{"name":"scroll-budget.png","type":"image","path":"/tmp/nonexistent-e2e/scroll-budget.png"},{"name":"build.log","type":"file","path":"/tmp/nonexistent-e2e/build.log"}],"quote":{"refMessageId":"m-1","excerpt":"滚动 p95 帧耗预算 24ms","senderRole":"user","senderName":"Mashiro"}}"#,
            // 3 ai markdown（标题/列表/粗体/行内码/围栏；"## 前置空格断开闭定界序列）
            ##"{"type":"ai","text":" ## 滚动预算结论\n\n- 平均 FPS **58.3**，p95 帧耗 `18.2ms`\n- 卡顿帧 **3**（>34ms）\n\n```swift\nLazyVStack { ForEach(messages) { m in MessageRowView(message: m) } }\n```\n\n预算留档见 [PERF-BUDGET](perf-budget)。","timestamp":\##(now - 790_000),"model":"glm-5.3-flash","durationMs":5200}"##,
            // 4 tool 成
            #"{"type":"tool","label":"Bash","summary":"xcodebuild StandKitUI 双目标通过","content":"** BUILD SUCCEEDED **\nexit 0","isError":false,"input":"xcodebuild -scheme StandKitUI build"}"#,
            // 5 tool 败
            #"{"type":"tool","label":"SwiftTest","summary":"1 个用例失败：AttachmentCacheTests.evict","content":"XCTAssertEqual failed","isError":true,"input":"swift test --filter AttachmentCache"}"#,
            // 6 ask 已答（ask 模式问答行）
            #"{"type":"ask","question":"预算线定 p95 帧耗 24ms 还是 16ms？","answer":"24ms（模拟器基线，真机再收紧）","timestamp":\#(now - 600_000),"model":"glm-5.3-flash","durationMs":3100}"#,
            // 7 askUser 卡（已答：后跟 answerOf user 行）
            #"{"type":"askUser","requestId":"ask-req-e2e-1","items":[{"question":"采样时长取多少？","options":[{"label":"8 秒","description":"默认，证据文件小"},{"label":"15 秒","description":"更稳，但截图慢"}]}]}"#,
            // 8 askUser 的作答行（answerOf → 卡已答面）
            #"{"type":"user","text":"8 秒","timestamp":\#(now - 500_000),"attachments":[],"answerOf":"ask-req-e2e-1"}"#,
            // 9 agent 子代理行
            #"{"type":"agent","agentId":"perf-probe","text":"子代理采样完成：p95=18.2ms","timestamp":\#(now - 400_000)}"#,
            // 10 askPermission 权限卡
            #"{"type":"askPermission","toolName":"Bash","summary":"需要执行 simctl 截图（只读）","input":"xcrun simctl io booted screenshot"}"#,
            // 11 system 行
            #"{"type":"system","content":"会话已镜像到本地（离线可读）"}"#,
            // 12 mcpCard 行
            #"{"type":"mcpCard","requestId":"mcp-req-1","serverId":"fs","toolName":"read_file","card":{},"status":"done","isError":false,"createdAtMs":\#(now - 200_000),"expiresAtMs":\#(now + 600_000),"resultSummary":"读取 PERF-BUDGET.md 87 行"}"#,
            // 13 注入 user 行（系统/日程事件广播形）
            #"{"type":"user","text":"日程注入：预算读数 16:00 归档","injected":true,"source":"schedule","timestamp":\#(now - 100_000),"header":"SCHEDULE · B-3 · 预算归档 · 待办"}"#,
        ]
        let dtos = rows.compactMap { raw -> UiMessageDTO? in
            guard let d = raw.data(using: .utf8),
                  let dto = try? JSONDecoder().decode(UiMessageDTO.self, from: d) else { return nil }
            return dto
        }
        try? mirror.replaceMessages(sessionId: sid, offset: 0, messages: dtos, rawRows: rows)
        return sid
    }

    /// STANDKIT_E2E_PERF_SEED=<n>：种一个 n 行长会话（user/ai 交替 + 少量 tool），
    /// 返回会话 id（App 壳据此自动打开并跑滚动探针）。
    static func perfSeedIfRequested(_ env: [String: String], mirror: SessionMirror) -> String? {
        guard let raw = env["STANDKIT_E2E_PERF_SEED"], let count = Int(raw), count > 0 else { return nil }
        let sid = "e2e-perf-seed"
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let summary = SessionSummary(
            id: sid, name: "长会话性能样例（\(count) 行）", createdAt: now, updatedAt: now,
            hasUnread: false, safetyMode: "confirm-edits")
        try? mirror.upsertSessions([summary])
        var rows: [String] = []
        rows.reserveCapacity(count)
        for i in 0..<count {
            let ts = now - Int64(count - i) * 1_000
            if i % 10 == 3 {
                rows.append(#"{"type":"tool","label":"Read","summary":"读 #\#(i) 段","content":"行内容示例 \#(i)","isError":false,"input":"read perf"}"#)
            } else if i % 2 == 0 {
                rows.append(#"{"type":"user","text":"性能探针第 \#(i) 条：请继续滚动采样","timestamp":\#(ts),"attachments":[]}"#)
            } else {
                rows.append(#"{"type":"ai","text":"第 \#(i) 条回应：**采样进行中**，帧耗读数随滚动累计。","timestamp":\#(ts),"model":"glm-5.3-flash"}"#)
            }
        }
        // 分片落镜像（整段 5000 行一个事务过大，按 500 一片）。
        var offset = 0
        while offset < rows.count {
            let end = min(offset + 500, rows.count)
            let slice = rows[offset..<end]
            let dtos = slice.compactMap { raw -> UiMessageDTO? in
                guard let d = raw.data(using: .utf8),
                      let dto = try? JSONDecoder().decode(UiMessageDTO.self, from: d) else { return nil }
                return dto
            }
            try? mirror.mergeMessages(sessionId: sid, offset: offset, messages: dtos, rawRows: Array(slice))
            offset = end
        }
        return sid
    }

    /// STANDKIT_E2E_LIVE_SEED=1：向 live 引擎注入一段在飞轮次（textDelta×N +
    /// toolStart/toolArg + thinking）——**不收口**（流式在飞面保持可见供截图）。
    /// 真帧面由 wire E2E（b3-live-streaming.mjs）与 macOS 单测钉；此脚手架只补
    /// 「模拟器 WS 静默失败」限制下的截图腿。
    static func liveSeedIfRequested(_ env: [String: String], live: LiveUpdateEngine?) {
        guard env["STANDKIT_E2E_LIVE_SEED"] == "1", let live else { return }
        let sid = env["STANDKIT_E2E_LIVE_SESSION"]
            ?? env["STANDKIT_E2E_OPEN_DETAIL"]
            ?? "e2e-render-seed"
        live.ingest(.thinkingDelta(sessionId: sid, delta: "用户要长会话滚动预算，先看 mirror 行数…"))
        live.ingest(.textDelta(sessionId: sid, delta: "正在跑滚动性能探针：", round: 1, block: 1))
        live.ingest(.textDelta(sessionId: sid, delta: "8 秒采样、贴底↔回顶循环；", round: 1, block: 1))
        live.ingest(.textDelta(sessionId: sid, delta: "读数落 PERF-BUDGET。", round: 1, block: 2))
        live.ingest(.toolStart(sessionId: sid, label: "ScrollPerfProbe"))
        live.ingest(.toolArgDelta(sessionId: sid, toolName: "ScrollPerfProbe", delta: "seconds=8 rows=5000"))
    }

    /// STANDKIT_E2E_ASK_SEED=1（B-4 作答通道截图腿）：种一个**未答** askUser 卡会话
    ///（可寻址 requestId + 选项题 + 自由题），返回会话 id（App 壳自动开详情——
    /// 卡面呈现「可点选项 + 自由输入 + 作答按钮」的交互形态）。作答发送腿在无
    /// 凭据形态下如实失败（statusText 提示），卡面交互形态照常可截图。
    static func askSeedIfRequested(_ env: [String: String], mirror: SessionMirror) -> String? {
        guard env["STANDKIT_E2E_ASK_SEED"] == "1" else { return nil }
        let sid = "e2e-ask-seed"
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let summary = SessionSummary(
            id: sid, name: "B-4 作答通道样例", createdAt: now, updatedAt: now, hasUnread: false,
            safetyMode: "confirm-edits")
        try? mirror.upsertSessions([summary])
        let rows: [String] = [
            #"{"type":"user","text":"部署前需要你确认两个问题","timestamp":\#(now - 60_000),"attachments":[]}"#,
            #"{"type":"ai","text":"好的，逐项确认后我再动部署。","timestamp":\#(now - 59_000),"model":"glm-5.3-flash"}"#,
            // 未答 askUser 卡（可寻址；B-4 交互作答形态演示面）
            #"{"type":"askUser","requestId":"ask-req-b4-e2e-1","items":[{"question":"用哪个部署方案？","options":[{"label":"蓝绿部署","description":"双实例切换，回滚最快"},{"label":"滚动升级","description":"单实例原地滚，省资源"}]},{"question":"补充说明（可空）","options":[]}]}"#,
        ]
        let dtos = rows.compactMap { raw -> UiMessageDTO? in
            guard let d = raw.data(using: .utf8),
                  let dto = try? JSONDecoder().decode(UiMessageDTO.self, from: d) else { return nil }
            return dto
        }
        try? mirror.replaceMessages(sessionId: sid, offset: 0, messages: dtos, rawRows: rows)
        return sid
    }

    /// STANDKIT_E2E_DRAFT_SEED=1（B-5 M4 草稿留存截图腿）：种一个会话并**写入
    /// 持久草稿**（DraftStore.standard——与 App 运行面同一存储），返回会话 id
    ///（App 壳自动开详情，composer 显示恢复的草稿）。重载腿（不带本种子重启，
    /// 只 STANDKIT_E2E_OPEN_DETAIL 同会话）验证「重载后草稿恢复」——恢复读数
    /// 由 SessionDetailModel 的 B5DRAFT NSLog 留证。
    static func draftSeedIfRequested(_ env: [String: String], mirror: SessionMirror) -> String? {
        guard env["STANDKIT_E2E_DRAFT_SEED"] == "1" else { return nil }
        let sid = "e2e-draft-seed"
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let summary = SessionSummary(
            id: sid, name: "B-5 草稿留存样例", createdAt: now, updatedAt: now, hasUnread: false,
            safetyMode: "confirm-edits")
        try? mirror.upsertSessions([summary])
        let rows: [String] = [
            #"{"type":"user","text":"草稿恢复演示：关掉 App 再回来，输入框应还有半句话","timestamp":\#(now - 30_000),"attachments":[]}"#,
            #"{"type":"ai","text":"好，草稿按会话持久（DraftStore），重载后自动恢复。","timestamp":\#(now - 29_000),"model":"glm-5.3-flash"}"#,
        ]
        let dtos = rows.compactMap { raw -> UiMessageDTO? in
            guard let d = raw.data(using: .utf8),
                  let dto = try? JSONDecoder().decode(UiMessageDTO.self, from: d) else { return nil }
            return dto
        }
        try? mirror.replaceMessages(sessionId: sid, offset: 0, messages: dtos, rawRows: rows)
        DraftStore().save("B-5 草稿恢复样例：重启后这句话应仍在输入框（M4 本地留存腿）",
                          sessionId: sid)
        return sid
    }
}

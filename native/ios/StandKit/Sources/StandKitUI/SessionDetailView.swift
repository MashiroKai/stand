// 会话详情视图（B-3）：长列表 = ScrollView + LazyVStack（5000+ 行滚动预算腿，
// 仅可见行进渲染）；消息行按类型渲染（MessageRowView 子集面）；live 在飞段
// （流式 AI 气泡 + 工具卡）拼尾段；顶部「加载更早」接 history 正向分页腿 +
// 显示窗增长；下拉刷新接 latest 腿。B-2：底部输入条接发件箱发送；user 行长按/右键
// = 撤回最后一行；recalled 行渲染占位。B-4：askUser 卡交互作答（onAskAnswer）。
// B-8 返工轮：双形态——shellEmbedded（macOS 控制台壳内：头部浮条归壳，输入条
// = ComposerBar 玻璃卡浮于消息流上，滚动贴底 pill，容器宽环境注入泡宽百分比）
// 与推移形态（iOS：同 ComposerBar 落底 V 栈）。web 参照：#chat pad 8/0/36、
// 行距 12、无日期分隔线、无选中空态面（空白 + 输入条照常挂载）。

import SwiftUI
import UniformTypeIdentifiers
import StandKitCore

/// 滚动贴底判据（内容底缘在命名坐标空间里的 maxY；> 视口 + 阈值 = 已离底）。
private struct BottomAnchorKey: PreferenceKey {
    static var defaultValue: CGFloat = .infinity
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = min(value, nextValue()) }
}

public struct SessionDetailView: View {
    @State private var model: SessionDetailModel
    /// 撰写草稿绑定（B-5 M4 本地留存：所有权在 SessionDetailModel.composerDraft，
    /// 改动即持久（DraftStore），重载/重开恢复；视图零持有状态）。
    private var draft: Binding<String> {
        Binding(get: { model.composerDraft }, set: { model.composerDraft = $0 })
    }
    /// B-4 导入面：fileImporter 在飞。
    @State private var isImporting = false
    /// B-8 返工轮：控制台壳内嵌形态（头部/输入条布局归 web 形态；iOS 推移态不变）。
    private let shellEmbedded: Bool
    /// 连接态（胶囊带展示；壳按 credentialConfigured 下发）。
    private let online: Bool
    /// 会话安全档（胶囊带展示）。
    private let safetyMode: String?
    /// 滚动离底 → 贴底 pill 可见。
    @State private var showScrollPill = false
    /// B-10 回合分组计划（显示窗行序 → 摘要行插入 + tucked 标；重建点 = 行集变化）。
    @State private var turnPlan: [TurnPlanElement] = []
    /// B-10 摘要行展开态（turnKey → 展开；默认折叠 = web turnState 'done' 出生态；
    /// 切换无动画——2026-09-06 作者反馈同律）。
    @State private var expandedTurns: Set<String> = []
    /// E2E 展开脚手架已施放（一次性）。
    @State private var e2eExpandApplied = false

    public init(model: SessionDetailModel, shellEmbedded: Bool = false,
                online: Bool = true, safetyMode: String? = nil) {
        _model = State(initialValue: model)
        self.shellEmbedded = shellEmbedded
        self.online = online
        self.safetyMode = safetyMode
    }

    /// 导出纪要（Markdown；镜像显示窗全量行）。
    private var exportText: String {
        ConversationExporter.markdown(sessionTitle: model.title, messages: model.messages)
    }

    private var exportFileName: String {
        ConversationExporter.fileName(sessionTitle: model.title)
    }

    /// 导入类型面：纯文本族（.txt/.md/.log；二进制面 B-4 不解析——缺项登记）。
    private static var importTypes: [UTType] {
        [.plainText, .text, UTType(filenameExtension: "md"),
         UTType(filenameExtension: "markdown"), UTType(filenameExtension: "log")].compactMap { $0 }
    }

    /// 胶囊带模型名（显示窗内最近一条 AI 行的型号；真实数据展示）。
    private var lastAIModel: String? {
        for m in model.messages.suffix(30).reversed() {
            if case let .ai(_, mdl, _, _) = MessageContent.parse(rawJSON: m.rawJSON,
                                                                 fallbackType: m.type,
                                                                 fallbackText: m.text) {
                if let mdl, !mdl.isEmpty { return mdl }
            }
        }
        return nil
    }

    public var body: some View {
        if shellEmbedded {
            shellBody
        } else {
            stackBody
        }
    }

    // MARK: 控制台壳内嵌（web #chat + #input-area 浮层形态）

    private var shellBody: some View {
        VStack(spacing: 0) {
            messageList
            // web：输入条浮于消息流上（#input-area absolute bottom）——此处以
            // 列表底垫 + 底部浮层等效（浮层随壳主栏 margin 落位）。
        }
        .overlay(alignment: .bottom) {
            ComposerBar(
                text: draft,
                onSend: { Task { await sendDraft() } },
                onAttach: { isImporting = true },
                online: online,
                model: lastAIModel,
                safetyMode: safetyMode,
                status: online ? "在线" : "离线")
                .padding(.bottom, DS.space(named: "hair"))
                .allowsHitTesting(true)
        }
        .fileImporter(isPresented: $isImporting, allowedContentTypes: Self.importTypes) { result in
            guard case let .success(url) = result else { return }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else {
                model.setStatusText("导入失败：文件不可读")
                return
            }
            let r = ImportedDraft.from(data: data, suggestedName: url.lastPathComponent)
            model.composerDraft = r.text
            model.setStatusText(r.truncated ? "已导入（超长截断）" : "已导入：\(url.lastPathComponent)")
        }
        .overlay(alignment: .bottom) {
            if let status = model.statusText {
                Text(status)
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(DS.frameText)
                    .padding(.horizontal, DS.space(named: "s3"))
                    .padding(.vertical, DS.space(named: "small"))
                    .background(.ultraThinMaterial, in: Capsule())
                    .overlay(Capsule().strokeBorder(DS.glassBorder, lineWidth: 1))
                    .padding(.bottom, 96)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .refreshable { await model.refresh() }
        .task {
            // B-4 导入/分享腿：列表工厂下发的待预填文本置入撰写框（一次性消费）。
            if let pending = model.pendingComposerText {
                model.composerDraft = pending
                model.pendingComposerText = nil
            }
            model.reload() // 镜像先显（离线原点）
            rebuildPlan() // B-10 计划首建（镜像先显面）
            await model.refresh() // 再拉 latest 尾段覆盖（在线自动加载历史）
            rebuildPlan()
            await model.pollWhilePending() // 有在途条时轻轮询推进状态
            if model.e2eAutoRecall {
                await model.recallLastUserMessage()
                model.reload()
                rebuildPlan()
            }
        }
        .onChange(of: model.messages) { _, _ in
            // B-10 行集变化（刷新/加载更早/live 收口）→ 计划重建。
            rebuildPlan()
        }
        .task { await model.observeLive() }
        .task { await model.observeAsks() }
    }

    // MARK: 推移形态（iOS；B-0 起，返工轮换 ComposerBar 皮）

    private var stackBody: some View {
        VStack(spacing: 0) {
            messageList
            ComposerBar(
                text: draft,
                onSend: { Task { await sendDraft() } },
                onAttach: { isImporting = true },
                online: online,
                model: lastAIModel,
                safetyMode: safetyMode,
                status: online ? "在线" : "离线")
                .padding(.vertical, DS.space(named: "small"))
                .background(.bar)
        }
        .navigationTitle(model.title.isEmpty ? "会话" : model.title)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .refreshable { await model.refresh() }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    ShareLink(item: exportText, preview: SharePreview(exportFileName)) {
                        Label("导出 Markdown 纪要", systemImage: "square.and.arrow.up")
                    }
                    .disabled(model.messages.isEmpty)
                    Button {
                        isImporting = true
                    } label: {
                        Label("导入文本文件…", systemImage: "square.and.arrow.down")
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel("导入导出")
            }
        }
        .fileImporter(isPresented: $isImporting, allowedContentTypes: Self.importTypes) { result in
            guard case let .success(url) = result else { return }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else {
                model.setStatusText("导入失败：文件不可读")
                return
            }
            let r = ImportedDraft.from(data: data, suggestedName: url.lastPathComponent)
            model.composerDraft = r.text
            model.setStatusText(r.truncated ? "已导入（超长截断）" : "已导入：\(url.lastPathComponent)")
        }
        .overlay(alignment: .bottom) {
            if let status = model.statusText {
                Text(status)
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(DS.frameTextMuted)
                    .padding(.horizontal, DS.space(named: "s3"))
                    .padding(.vertical, DS.space(named: "small"))
                    .background(.thinMaterial, in: Capsule())
                    .padding(.bottom, 64)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .task {
            if let pending = model.pendingComposerText {
                model.composerDraft = pending
                model.pendingComposerText = nil
            }
            model.reload()
            rebuildPlan()
            await model.refresh()
            rebuildPlan()
            await model.pollWhilePending()
            if model.e2eAutoRecall {
                await model.recallLastUserMessage()
                model.reload()
                rebuildPlan()
            }
        }
        .onChange(of: model.messages) { _, _ in
            rebuildPlan()
        }
        .task { await model.observeLive() }
        .task { await model.observeAsks() }
        .task {
            if model.e2ePerfProbe {
                try? await Task.sleep(nanoseconds: 1_200_000_000)
                #if canImport(UIKit)
                ScrollPerfProbe.run(seconds: 8, label: "detail-\(model.sessionId)",
                                    rows: model.messages.count)
                #endif
            }
        }
    }

    // MARK: 消息列（web #chat：行距 12、无日期分隔线、无列限宽；容器宽经环境
    // 注入 = 泡宽 80%/100%/85% 的基准；shell 形态顶垫 74 = 头部浮条让位、底垫
    // 96 = 输入条浮层让位；滚动离底出贴底 pill）

    private var messageList: some View {
        GeometryReader { geo in
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: DS.space(named: "s3")) {
                        Color.clear.frame(height: 1).id("top-anchor")
                        if model.hasMoreOlder {
                            loadOlderRow
                        }
                        // B-10 计划渲染：摘要行 + 行（折叠只隐不删，行序不动）。
                        ForEach(turnPlan) { el in
                            planElementView(el)
                                .id(el.id)
                        }
                        ForEach(model.pendingSends) { p in
                            PendingSendRow(entry: p)
                        }
                        liveSection
                        Color.clear.frame(height: 1).id("bottom-anchor")
                            .background(GeometryReader { g in
                                Color.clear.preference(
                                    key: BottomAnchorKey.self,
                                    value: g.frame(in: .named("chatScroll")).maxY)
                            })
                    }
                    .padding(.horizontal, shellEmbedded ? DS.space(named: "small") : DS.space(named: "s3"))
                    .padding(.top, shellEmbedded ? 74 : DS.space(named: "s2"))
                    .padding(.bottom, shellEmbedded ? 96 : DS.space(named: "s2"))
                }
                .coordinateSpace(name: "chatScroll")
                .onPreferenceChange(BottomAnchorKey.self) { bottomY in
                    let away = bottomY > geo.size.height + 60
                    if showScrollPill != away { showScrollPill = away }
                }
                .environment(\.bubbleContainerWidth, geo.size.width)
                .overlay(alignment: .bottom) {
                    if shellEmbedded, showScrollPill {
                        ScrollBottomPill {
                            withAnimation(.easeOut(duration: 0.2)) {
                                proxy.scrollTo("bottom-anchor", anchor: .bottom)
                            }
                        }
                        .padding(.bottom, 92)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .onAppear {
                    // 首显贴底（最新消息面；web 参照 NEAR_BOTTOM 跟随的初值面）。
                    proxy.scrollTo("bottom-anchor", anchor: .bottom)
                }
                .onChange(of: model.messages.count) { _, _ in
                    if model.e2eTurnMode != nil {
                        // E2E 折叠腿：回合头区入画（贴底时折叠差区全在视口上方，
                        // 两态渲染逐字节同图——脚手架滚动到顶；缺席 = 零开销）。
                        proxy.scrollTo("top-anchor", anchor: .top)
                    } else {
                        proxy.scrollTo("bottom-anchor", anchor: .bottom)
                    }
                }
                .onChange(of: model.liveTurn?.deltaText.count) { _, _ in
                    // 流式增量跟随（B-3 简化面：始终贴底；近底判定后续批细化）。
                    proxy.scrollTo("bottom-anchor", anchor: .bottom)
                }
            }
        }
    }

    /// live 在飞段（流式 AI 气泡 + 工具卡 + 注入行占位；注入行走共享 InjectedBubbleView）。
    @ViewBuilder
    private var liveSection: some View {
        if let turn = model.liveTurn, turn.hasContent {
            ForEach(0..<turn.injectedRows.count, id: \.self) { i in
                let row = turn.injectedRows[i]
                InjectedBubbleView(source: row.source, header: nil, quote: nil, text: row.text)
            }
            ForEach(turn.toolCards) { card in
                LiveToolCardView(card: card)
            }
            if !turn.deltaText.isEmpty || !turn.isFinished {
                AiMessageView(text: turn.deltaText, model: nil, durationMs: nil,
                              thinking: turn.thinking.isEmpty ? nil : turn.thinking,
                              timestampMs: turn.lastEventAtMs, isStreaming: !turn.isFinished)
            }
        }
    }

    /// 计划元素渲染（B-10：header / 原样行 / ai 思考子行 / ai 正文子行）。
    @ViewBuilder
    private func planElementView(_ el: TurnPlanElement) -> some View {
        switch el.kind {
        case .header:
            if let h = el.header {
                TurnHeaderView(header: h, expanded: expandedTurns.contains(h.turnKey)) {
                    toggleTurn(h.turnKey)
                }
            }
        case .aiThinking:
            if let m = el.message, let thinking = TurnGrouping.aiThinking(m) {
                if el.tucked {
                    Color.clear.frame(height: 0)
                } else {
                    ThinkingRow(thinking: thinking)
                }
            }
        case .aiText, .row:
            if let m = el.message {
                MessageRowView(
                    message: m,
                    resolvedAsks: model.resolvedAsks,
                    attachments: model.attachmentStore,
                    onRecall: { Task { await model.recallLastUserMessage() } },
                    onAskAnswer: { rid, answers in
                        Task { await model.answerAsk(requestId: rid, answers: answers) }
                    },
                    isSubmittingAsks: model.isSubmittingAsk,
                    tucked: el.tucked,
                    omitThinking: el.kind == .aiText)
            }
        }
    }

    /// 摘要行切换（无动画——web 2026-09-06 「动画太卡顿」动画层全摘同律）。
    private func toggleTurn(_ key: String) {
        if expandedTurns.contains(key) {
            expandedTurns.remove(key)
        } else {
            expandedTurns.insert(key)
        }
        rebuildPlan()
    }

    /// 计划重建（行集变化 / 展开态变化；E2E 读数行 B10TURN 供闸门）。
    private func rebuildPlan() {
        if model.e2eTurnMode == "expand", !e2eExpandApplied, !model.messages.isEmpty {
            // E2E 脚手架：全摘要行展开一次（simctl 无法注入点按；缺席 = 零开销）。
            // 仅在数据落面后施放——首建空镜像时消耗会导致探针 0 header、展开态恒空。
            e2eExpandApplied = true
            let probe = TurnGrouping.plan(messages: model.messages, expandedTurns: [])
            expandedTurns = Set(probe.compactMap { $0.header?.turnKey })
        }
        turnPlan = TurnGrouping.plan(messages: model.messages, expandedTurns: expandedTurns)
        if model.e2eTurnMode != nil, !model.messages.isEmpty {
            // E2E 读数只在数据落面后打（首建空镜像行不打，防闸门捕获刷新前态）。
            let headers = turnPlan.filter { $0.kind == .header }
            let expanded = headers.filter { h in
                h.header.map { expandedTurns.contains($0.turnKey) } ?? false
            }.count
            NSLog("B10TURN headers=\(headers.count) expanded=\(expanded) collapsed=\(headers.count - expanded) rows=\(model.messages.count)")
            // B-11 ③ 计数一致读数（机器判据）：每枚摘要行「工具 N 次」= 该轮组内
            // type=tool 行数——B-10 未定项收口（文档曾目视误读，TurnGroupingTests 同判据）。
            if !headers.isEmpty {
                var groups: [[TurnPlanElement]] = []
                for el in turnPlan {
                    if el.kind == .header || groups.isEmpty { groups.append([el]) }
                    else { groups[groups.count - 1].append(el) }
                }
                var checked = 0
                var mismatched = 0
                for g in groups {
                    guard let h = g.first, h.kind == .header, let header = h.header else { continue }
                    let toolsInGroup = g.filter { $0.message?.type == "tool" }.count
                    let declared = header.segments.compactMap { seg -> Int? in
                        guard seg.hasPrefix("工具 "), seg.hasSuffix(" 次") else { return nil }
                        return Int(seg.dropFirst(3).dropLast(2))
                    }.first ?? 0
                    checked += 1
                    if declared != toolsInGroup { mismatched += 1 }
                }
                NSLog("B11TURN headers=\(headers.count) countChecked=\(checked) countMismatch=\(mismatched)")
            }
        }
    }

    private var loadOlderRow: some View {
        Button {
            Task { await model.loadOlder() }
        } label: {
            HStack {
                Spacer()
                if model.isLoadingOlder {
                    ProgressView()
                } else {
                    Text("加载更早的消息").font(DS.font(named: "hint")).foregroundStyle(DS.frameTextMuted)
                }
                Spacer()
            }
        }
        .disabled(model.isLoadingOlder)
        .accessibilityLabel("加载更早的消息")
    }

    // MARK: 发送

    private func sendDraft() async {
        let text = model.composerDraft
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        model.composerDraft = ""
        await model.send(text)
    }
}

/// 发件箱在途条（pending/sending）：同一气泡形 + 在途态角标。
struct PendingSendRow: View {
    let entry: PendingSendDisplay

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            ZStack {
                Circle().fill(DS.statusWarn.opacity(0.16))
                Image(systemName: entry.status == "sending" ? "paperplane.fill" : "clock")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(DS.statusWarn)
            }
            .frame(width: 30, height: 30)

            VStack(alignment: .leading, spacing: 2) {
                Text(entry.text)
                    .font(DS.font(named: "bubble"))
                Text(statusLabel)
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextMuted)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("待发送：\(entry.text)")
    }

    private var statusLabel: String {
        switch entry.status {
        case "sending": return "发送中…"
        default: return entry.attempts > 0 ? "待发送（重试第 \(entry.attempts) 次）" : "待发送"
        }
    }
}

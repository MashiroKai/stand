// 会话详情视图（B-3）：长列表 = ScrollView + LazyVStack（5000+ 行滚动预算腿，
// 仅可见行进渲染）；消息行按类型渲染（MessageRowView 子集面）；live 在飞段
// （流式 AI 气泡 + 工具卡）拼尾段；顶部「加载更早」接 history 正向分页腿 +
// 显示窗增长；下拉刷新接 latest 腿。B-2：底部输入条接发件箱发送；user 行长按/右键
// = 撤回最后一行；recalled 行渲染占位。

import SwiftUI
import StandKitCore

public struct SessionDetailView: View {
    @State private var model: SessionDetailModel
    @State private var draft: String = ""

    public init(model: SessionDetailModel) {
        _model = State(initialValue: model)
    }

    public var body: some View {
        VStack(spacing: 0) {
            messageList
            composer
        }
        .navigationTitle(model.title.isEmpty ? "会话" : model.title)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .refreshable { await model.refresh() }
        .overlay(alignment: .bottom) {
            if let status = model.statusText {
                Text(status)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(.thinMaterial, in: Capsule())
                    .padding(.bottom, 64)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .task {
            model.reload() // 镜像先显（离线原点）
            await model.refresh() // 再拉 latest 尾段覆盖（在线自动加载历史）
            await model.pollWhilePending() // 有在途条时轻轮询推进状态
            if model.e2eAutoRecall {
                // E2E 脚手架（B-2 撤回占位可见性腿）：撤回后只 reload、不 refresh——
                // 占位行保持可见供截图（下一次刷新会被引擎权威形收平，属既定语义）。
                await model.recallLastUserMessage()
                model.reload()
            }
        }
        .task {
            // live 流式面（B-3）：常驻消费本会话事件；视图消失 = 任务取消 = 流退出。
            await model.observeLive()
        }
        .task {
            // E2E 脚手架（B-3 长列表预算腿）：就位后跑滚动探针（读数落盘 + NSLog）。
            if model.e2ePerfProbe {
                try? await Task.sleep(nanoseconds: 1_200_000_000)
                #if canImport(UIKit)
                ScrollPerfProbe.run(seconds: 8, label: "detail-\(model.sessionId)",
                                    rows: model.messages.count)
                #endif
            }
        }
    }

    private var messageList: some View {
        Group {
            if model.messages.isEmpty && model.pendingSends.isEmpty
                && !(model.liveTurn?.hasContent ?? false) {
                ContentUnavailableView(
                    "还没有消息",
                    systemImage: "text.bubble",
                    description: Text("连接引擎同步后显示该会话的历史消息；离线时显示上次同步的镜像。")
                )
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 10) {
                            if model.hasMoreOlder {
                                loadOlderRow
                            }
                            ForEach(model.messages) { m in
                                MessageRowView(
                                    message: m,
                                    resolvedAsks: model.resolvedAsks,
                                    attachments: model.attachmentStore) {
                                    Task { await model.recallLastUserMessage() }
                                }
                                .id(m.id)
                            }
                            ForEach(model.pendingSends) { p in
                                PendingSendRow(entry: p)
                            }
                            liveSection
                            Color.clear.frame(height: 1).id("bottom-anchor")
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                    }
                    .onAppear {
                        // 首显贴底（最新消息面；web 参照 NEAR_BOTTOM 跟随的初值面）。
                        proxy.scrollTo("bottom-anchor", anchor: .bottom)
                    }
                    .onChange(of: model.messages.count) { _, _ in
                        proxy.scrollTo("bottom-anchor", anchor: .bottom)
                    }
                    .onChange(of: model.liveTurn?.deltaText.count) { _, _ in
                        // 流式增量跟随（B-3 简化面：始终贴底；近底判定后续批细化）。
                        proxy.scrollTo("bottom-anchor", anchor: .bottom)
                    }
                }
            }
        }
    }

    /// live 在飞段（流式 AI 气泡 + 工具卡 + 注入行占位）。
    @ViewBuilder
    private var liveSection: some View {
        if let turn = model.liveTurn, turn.hasContent {
            ForEach(turn.injectedRows.indices, id: \.self) { i in
                let row = turn.injectedRows[i]
                HStack(alignment: .top, spacing: 10) {
                    AuthorBadge(text: "系", color: .purple)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("注入 · \(row.source ?? "system")")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.purple)
                        Text(row.text)
                            .font(.callout)
                    }
                    Spacer(minLength: 0)
                }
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

    private var loadOlderRow: some View {
        Button {
            Task { await model.loadOlder() }
        } label: {
            HStack {
                Spacer()
                if model.isLoadingOlder {
                    ProgressView()
                } else {
                    Text("加载更早的消息").font(.footnote)
                }
                Spacer()
            }
        }
        .disabled(model.isLoadingOlder)
        .accessibilityLabel("加载更早的消息")
    }

    // MARK: 输入条（B-2 发件箱发送）

    private var composer: some View {
        HStack(spacing: 8) {
            TextField("发消息…", text: $draft, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .lineLimit(1...4)
                .submitLabel(.send)
                .onSubmit { Task { await sendDraft() } }
            Button {
                Task { await sendDraft() }
            } label: {
                Image(systemName: "paperplane.fill")
            }
            .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityLabel("发送")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private func sendDraft() async {
        let text = draft
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        draft = ""
        await model.send(text)
    }
}

/// 发件箱在途条（pending/sending）：同一气泡形 + 在途态角标。
struct PendingSendRow: View {
    let entry: PendingSendDisplay

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            ZStack {
                Circle().fill(Color.orange.opacity(0.16))
                Image(systemName: entry.status == "sending" ? "paperplane.fill" : "clock")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.orange)
            }
            .frame(width: 30, height: 30)

            VStack(alignment: .leading, spacing: 2) {
                Text(entry.text)
                    .font(.callout)
                Text(statusLabel)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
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

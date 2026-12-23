// 会话详情视图（B-1 最小消息面：渲染与输入；数据全走 SessionDetailModel）。
// 顶部「加载更早」行接 history 正向分页腿；下拉刷新接 latest 腿。
// B-2：底部输入条接发件箱发送（先写本地，pending 条带在途态显示）；
// user 行长按/右键 = 撤回最后一行（镜像标占位）；recalled 行渲染「消息已撤回」占位。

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
    }

    private var messageList: some View {
        Group {
            if model.messages.isEmpty && model.pendingSends.isEmpty {
                ContentUnavailableView(
                    "还没有消息",
                    systemImage: "text.bubble",
                    description: Text("连接引擎同步后显示该会话的历史消息；离线时显示上次同步的镜像。")
                )
            } else {
                List {
                    if model.hasMoreOlder {
                        loadOlderRow
                    }
                    ForEach(model.messages) { m in
                        MessageRow(message: m) {
                            Task { await model.recallLastUserMessage() }
                        }
                    }
                    ForEach(model.pendingSends) { p in
                        PendingSendRow(entry: p)
                    }
                }
                .listStyle(.plain)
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

struct MessageRow: View {
    let message: MirroredMessage
    /// 撤回动作（详情视图注入 → model.recallLastUserMessage；行内无模型引用）。
    var onRecall: (() -> Void)? = nil

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            ZStack {
                Circle().fill(Color.accentColor.opacity(0.16))
                Text(badge)
                    .font(.system(size: 13, weight: .semibold, design: .rounded))
                    .foregroundStyle(Color.accentColor)
            }
            .frame(width: 30, height: 30)

            VStack(alignment: .leading, spacing: 2) {
                if message.recalled {
                    // 撤回占位（镜像失效面）：引擎已删该行，本地标占位直至权威行收平。
                    Text("消息已撤回")
                        .font(.callout)
                        .italic()
                        .foregroundStyle(.secondary)
                } else {
                    Text(message.text.isEmpty ? "(\(message.type))" : message.text)
                        .font(.callout)
                }
                Text(Self.relative.string(for: Date(timeIntervalSince1970: TimeInterval(message.timestampMs) / 1000)) ?? "")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
        .contextMenu {
            if message.type == "user" && !message.recalled {
                Button {
                    onRecall?()
                } label: {
                    Label("撤回最后一条消息", systemImage: "arrow.uturn.backward")
                }
            }
        }
    }

    private var badge: String {
        switch message.type {
        case "user": return "我"
        case "ai", "assistant": return "AI"
        default: return String(message.type.prefix(1)).uppercased()
        }
    }

    static let relative: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .abbreviated
        return f
    }()
}

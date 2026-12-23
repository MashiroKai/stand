// 会话详情视图（B-1 最小消息面：渲染与输入；数据全走 SessionDetailModel）。
// 顶部「加载更早」行接 history 正向分页腿；下拉刷新接 latest 腿。

import SwiftUI
import StandKitCore

public struct SessionDetailView: View {
    @State private var model: SessionDetailModel

    public init(model: SessionDetailModel) {
        _model = State(initialValue: model)
    }

    public var body: some View {
        Group {
            if model.messages.isEmpty {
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
                        MessageRow(message: m)
                    }
                }
                .listStyle(.plain)
            }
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
                    .padding(.bottom, 8)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .task {
            model.reload() // 镜像先显（离线原点）
            await model.refresh() // 再拉 latest 尾段覆盖（在线自动加载历史）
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
}

struct MessageRow: View {
    let message: MirroredMessage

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
                Text(message.text.isEmpty ? "(\(message.type))" : message.text)
                    .font(.callout)
                Text(Self.relative.string(for: Date(timeIntervalSince1970: TimeInterval(message.timestampMs) / 1000)) ?? "")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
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

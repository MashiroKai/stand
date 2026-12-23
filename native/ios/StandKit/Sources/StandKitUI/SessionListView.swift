// 首个原生界面：离线先读本地库的会话列表（B-0）。
// 视图只渲染与输入（契约①）：数据全走 SessionListModel → SessionMirror。

import SwiftUI
import StandKitCore

public struct SessionListView: View {
    @State private var model: SessionListModel

    public init(model: SessionListModel) {
        _model = State(initialValue: model)
    }

    public var body: some View {
        NavigationStack {
            Group {
                if model.sessions.isEmpty {
                    ContentUnavailableView(
                        "还没有会话",
                        systemImage: "bubble.left.and.bubble.right",
                        description: Text("连接引擎同步后，这里会显示会话列表；离线时显示上次同步的本地数据。")
                    )
                } else {
                    List(model.sessions) { s in
                        SessionRow(session: s, isActive: s.id == model.activeId)
                    }
                    .listStyle(.plain)
                }
            }
            .navigationTitle("Stand")
            .toolbar {
                // topBarTrailing 为 iOS 专名；macOS（swift test 宿主）用 primaryAction。
                #if os(iOS)
                ToolbarItem(placement: .topBarTrailing) {
                    refreshButton
                }
                #else
                ToolbarItem(placement: .primaryAction) {
                    refreshButton
                }
                #endif
            }
            .refreshable { await model.refreshFromEngine() }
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
            .task { model.reload() }
        }
    }

    private var refreshButton: some View {
        Button {
            Task { await model.refreshFromEngine() }
        } label: {
            Image(systemName: "arrow.clockwise")
        }
        .accessibilityLabel("刷新")
    }
}

struct SessionRow: View {
    let session: MirroredSession
    let isActive: Bool

    var body: some View {
        HStack(spacing: 12) {
            ZStack {
                Circle()
                    .fill(Color.accentColor.opacity(0.16))
                Text(badge)
                    .font(.system(size: 15, weight: .semibold, design: .rounded))
                    .foregroundStyle(Color.accentColor)
            }
            .frame(width: 40, height: 40)

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(session.name.isEmpty ? "(未命名会话)" : session.name)
                        .font(.body.weight(isActive ? .semibold : .regular))
                        .lineLimit(1)
                    if session.hasUnread {
                        Circle().fill(Color.accentColor).frame(width: 8, height: 8)
                    }
                }
                Text(subtitle)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)

            Text(Self.relative.string(for: Date(timeIntervalSince1970: TimeInterval(session.updatedAtMs) / 1000)) ?? "")
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
        .padding(.vertical, 2)
    }

    private var badge: String {
        if let agent = session.agentName, let first = agent.first { return String(first) }
        if let kind = session.sessionKind, let first = kind.first { return String(first).uppercased() }
        return String(session.name.first ?? "#")
    }

    private var subtitle: String {
        let preview = session.lastPreview ?? session.agentName
        let parts = [preview, session.safetyMode.map { "安全档 \($0)" }]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
        return parts.joined(separator: " · ")
    }

    static let relative: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .abbreviated
        return f
    }()
}

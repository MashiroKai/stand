// 首个原生界面：离线先读本地库的会话列表（B-0）。
// 视图只渲染与输入（契约①）：数据全走 SessionListModel → SessionMirror。

import SwiftUI
import StandKitCore

public struct SessionListView: View {
    @State private var model: SessionListModel
    /// E2E 脚手架：model.detailToOpen 解析到后自动推详情（simctl 无法注入点按）。
    @State private var openDetail: MirroredSession?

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
                        NavigationLink {
                            SessionDetailView(model: model.makeDetailModel(session: s))
                        } label: {
                            SessionRow(session: s, isActive: s.id == model.activeId)
                        }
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
                ToolbarItem(placement: .topBarTrailing) {
                    updateMenu
                }
                #else
                ToolbarItem(placement: .primaryAction) {
                    refreshButton
                }
                ToolbarItem(placement: .primaryAction) {
                    updateMenu
                }
                #endif
            }
            .refreshable { await model.refreshFromEngine() }
            .navigationDestination(item: $openDetail) { s in
                SessionDetailView(model: model.makeDetailModel(session: s))
            }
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
                model.reload()
                // B-3 live 会话列表：sessionList 推帧（"" 通道）→ 重读（常驻循环；
                // 视图消失 = 任务取消 = 流迭代退出）。
                Task { await model.observeListLive() }
                // E2E 脚手架：等镜像里解析出目标会话就自动推详情（最多 60s；未启用脚手架零开销）。
                if model.autoOpenDetailId != nil {
                    for _ in 0..<120 {
                        if let d = model.detailToOpen { openDetail = d; break }
                        model.reload()
                        try? await Task.sleep(nanoseconds: 500_000_000)
                    }
                }
            }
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

    /// B-5 M7 检查更新入口：读发布清单 artifacts.ios.app 槽位，结果走状态行。
    private var updateMenu: some View {
        Menu {
            Button {
                Task { await model.checkForUpdates() }
            } label: {
                Label("检查更新", systemImage: "arrow.triangle.down.circle")
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel("更多")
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

// 首个原生界面：离线先读本地库的会话列表（B-0）。
// 视图只渲染与输入（契约①）：数据全走 SessionListModel → SessionMirror。
// B-8 桌面精修批：设计令牌接线（DS.*，web --ds-* 逐项对账，契约②）+ macOS 双栏
// NavigationSplitView（对齐 web 控制台桌面形态：侧栏列表 + 主栏详情；iOS 保持
// NavigationStack 推移形态）。行几何对账：头像 40（--conv-row-avatar-size）/
// 标题 13.5·500（--ds-fs-row + --conv-row-title-fw）/ 预览 12·muted（--conv-row-preview-*）
// / 时间 11·muted（--conv-row-time-*）/ 未读点 8·accent。

import SwiftUI
import StandKitCore

public struct SessionListView: View {
    @State private var model: SessionListModel
    /// E2E 脚手架：model.detailToOpen 解析到后自动推详情（simctl 无法注入点按）。
    @State private var openDetail: MirroredSession?
    /// macOS 双栏选中（split view 详情列；iOS 形态不消费）。
    @State private var selectedId: String?

    public init(model: SessionListModel) {
        _model = State(initialValue: model)
    }

    public var body: some View {
        #if os(macOS)
        splitBody
        #else
        stackBody
        #endif
    }

    // MARK: macOS 双栏（web 控制台桌面形态：侧栏列表 + 主栏详情）

    #if os(macOS)
    private var splitBody: some View {
        NavigationSplitView {
            sidebar
        } detail: {
            detailColumn
        }
        .tint(DS.accent)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                refreshButton
            }
            ToolbarItem(placement: .primaryAction) {
                updateMenu
            }
        }
        .overlay(alignment: .bottom) { statusPill }
        .onChange(of: model.detailToOpen) { _, d in
            // E2E 脚手架/深链打开：覆盖选中（split view 无推移动作）。
            if let d { selectedId = d.id }
        }
    }

    private var sidebar: some View {
        List(selection: $selectedId) {
            ForEach(model.sessions) { s in
                SessionRow(session: s, isActive: s.id == selectedId)
                    .tag(s.id)
            }
        }
        .listStyle(.sidebar)
        .refreshable { await model.refreshFromEngine() }
        .task {
            model.reload()
            // B-3 live 会话列表：sessionList 推帧（"" 通道）→ 重读（常驻循环）。
            Task { await model.observeListLive() }
            // E2E 脚手架：等镜像里解析出目标会话就自动选中（最多 60s；未启用零开销）。
            if model.autoOpenDetailId != nil {
                for _ in 0..<120 {
                    if model.detailToOpen != nil { break }
                    model.reload()
                    try? await Task.sleep(nanoseconds: 500_000_000)
                }
                if let d = model.detailToOpen { selectedId = d.id }
            }
        }
    }

    @ViewBuilder
    private var detailColumn: some View {
        if let sel = model.sessions.first(where: { $0.id == selectedId }) {
            SessionDetailView(model: model.makeDetailModel(session: sel))
                .id(sel.id)
                .onAppear { model.detailOpenedSink?(sel.id) }
        } else if model.sessions.isEmpty {
            ContentUnavailableView(
                "还没有会话",
                systemImage: "bubble.left.and.bubble.right",
                description: Text("连接引擎同步后，这里会显示会话列表；离线时显示上次同步的本地数据。")
            )
        } else {
            ContentUnavailableView(
                "选择一个会话",
                systemImage: "bubble.left.and.bubble.right",
                description: Text("左侧选择会话查看详情。")
            )
        }
    }
    #endif

    // MARK: iOS 推移形态（B-0 起）

    private var stackBody: some View {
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
                // topBarTrailing 为 iOS 专名（macOS unavailable）——双平台分支保留。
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
            .overlay(alignment: .bottom) { statusPill }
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
        .tint(DS.accent)
    }

    // MARK: 共享小件

    private var statusPill: some View {
        Group {
            if let status = model.statusText {
                Text(status)
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(DS.frameTextMuted)
                    .padding(.horizontal, DS.space(named: "s3"))
                    .padding(.vertical, DS.space(named: "small"))
                    .background(.thinMaterial, in: Capsule())
                    .padding(.bottom, DS.space(named: "s2"))
                    .transition(.move(edge: .bottom).combined(with: .opacity))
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

/// 会话行（几何/字阶 = web 会话列表行统一令牌逐项对账，见文件头注）。
struct SessionRow: View {
    let session: MirroredSession
    let isActive: Bool

    var body: some View {
        HStack(spacing: DS.space(named: "s3")) {
            ZStack {
                Circle()
                    .fill(DS.accent.opacity(0.16))
                Text(badge)
                    .font(.system(size: 15, weight: .semibold, design: .rounded))
                    .foregroundStyle(DS.accent)
            }
            .frame(width: 40, height: 40)

            VStack(alignment: .leading, spacing: DS.space(named: "half")) {
                HStack(spacing: DS.space(named: "small")) {
                    Text(session.name.isEmpty ? "(未命名会话)" : session.name)
                        .font(DS.font(named: "row").weight(isActive ? .semibold : .medium))
                        .foregroundStyle(DS.frameTextBright)
                        .lineLimit(1)
                    if session.hasUnread {
                        Circle().fill(DS.accent).frame(width: 8, height: 8)
                    }
                }
                Text(subtitle)
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(DS.frameTextMuted)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)

            Text(Self.relative.string(for: Date(timeIntervalSince1970: TimeInterval(session.updatedAtMs) / 1000)) ?? "")
                .font(DS.font(named: "meta"))
                .foregroundStyle(DS.frameTextMuted)
        }
        .padding(.vertical, DS.space(named: "small"))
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

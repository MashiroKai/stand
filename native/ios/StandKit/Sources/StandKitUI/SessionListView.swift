// 首个原生界面：离线先读本地库的会话列表（B-0）。
// 视图只渲染与输入（契约①）：数据全走 SessionListModel → SessionMirror。
// B-8 桌面精修批：设计令牌接线（DS.*，web --ds-* 逐项对账，契约②）+ macOS 双栏。
// B-8 返工轮（设计对齐拉近）：macOS 换 ConsoleShellView——web 控制台桌面形态
// 1:1 结构复刻（图标栏 + 会话列表列 + 主栏详情，浮动玻璃卡布局）；iOS 保持
// NavigationStack 推移形态。SessionRow = web .fm-conv-row 行解剖共享实现
//（头像 40 圆列 60 / 名称 13·500 / 时间 11 muted tabular / 摘要 12 muted /
// 未读点 / 置顶 pin；几何对账 design-system.css:196-222 + friends.css 行族）。

import SwiftUI
import StandKitCore

public struct SessionListView: View {
    @State private var model: SessionListModel
    /// E2E 脚手架：model.detailToOpen 解析到后自动推详情（simctl 无法注入点按）。
    @State private var openDetail: MirroredSession?
    /// iOS 推移形态选中（macOS 壳内选中走 ConsoleShellView）。
    @State private var selectedId: String?

    public init(model: SessionListModel) {
        _model = State(initialValue: model)
    }

    public var body: some View {
        #if os(macOS)
        ConsoleShellView(model: model)
        #else
        stackBody
        #endif
    }

    // MARK: iOS 推移形态（B-0 起；返工轮仅换行解剖与标题栏图标）

    #if !os(macOS)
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
                    .listRowInsets(EdgeInsets(top: 0, leading: DS.space(named: "s3"),
                                              bottom: 0, trailing: DS.space(named: "s3")))
                }
            }
            .navigationTitle("Stand")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    refreshButton
                }
                ToolbarItem(placement: .topBarTrailing) {
                    updateMenu
                }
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
    #endif

    // MARK: 共享小件（iOS 面用；macOS 面的刷新/更多在壳头部簇）

    #if !os(macOS)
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
    #endif
}

/// 会话行内容解剖（web .fm-conv-row 共享实现；iOS 列表行 / macOS 壳行双消费，
/// 行态背景在平台壳侧）：
///   · 头像列 60 定宽居中，头像 40 圆（--avatar-bg/-border/-fg，字形 15·500）；
///   · 首行 = 名称 13·500 + 时间 11 muted tabular（今天 HH:mm/昨天/周X/M月d日）+ 置顶 pin；
///   · 次行 = 摘要 12 muted 单行省略 + 未读点（计数数据面未接 → 免打扰点形态）；
///   · 行间无分隔线（间距 = 行内 8px 纵垫）。
struct SessionRow: View {
    let session: MirroredSession
    let isActive: Bool

    var body: some View {
        HStack(alignment: .center, spacing: DS.space(named: "s2")) {
            ZStack {
                Circle().fill(DS.avatarBg)
                Circle().strokeBorder(DS.avatarBorder, lineWidth: 1)
                Text(badge)
                    .font(DS.font(named: "title").weight(.medium))
                    .foregroundStyle(DS.avatarFg)
            }
            .frame(width: 40, height: 40)
            .frame(width: 60)

            VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                HStack(spacing: DS.space(named: "s2")) {
                    Text(session.name.isEmpty ? "(未命名会话)" : session.name)
                        .font(DS.font(named: "row"))
                        .foregroundStyle(DS.text)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    Text(ConvTimeFormat.label(session.updatedAtMs))
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextMuted)
                        .monospacedDigit()
                        .lineLimit(1)
                    if session.pinned == true {
                        Image(systemName: "pin.fill")
                            .font(.system(size: 9))
                            .foregroundStyle(DS.frameTextMuted.opacity(0.72))
                    }
                }
                HStack(spacing: DS.space(named: "s2")) {
                    Text(session.lastPreview ?? session.agentName ?? "")
                        .font(DS.font(named: "hint"))
                        .foregroundStyle(DS.frameTextMuted)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if session.unreadCount > 0 {
                        unreadBadge(session.unreadCount)
                    }
                }
            }
        }
        .padding(.vertical, DS.space(named: "hair"))
    }

    private var badge: String {
        if let agent = session.agentName, let first = agent.first { return String(first) }
        if let kind = session.sessionKind, let first = kind.first { return String(first).uppercased() }
        return String(session.name.first ?? "#")
    }

    /// 未读计数 pill（web design-system.css:1894-1923 计数角标族：min-width 18 /
    /// 高 18 / pill 全圆角 / badge-count-bg 底 / badge-count-fg 字 / fs-meta 11 ·
    /// weight 700 · tabular-nums；上限展示 "99+"——messages.js syncRowUnreadBadge
    /// unread > 99 ? '99+' 同口径）。B-8 的 10px 圆点形态随计数数据面接线退役。
    @ViewBuilder
    private func unreadBadge(_ count: Int) -> some View {
        Text(count > 99 ? "99+" : String(count))
            .font(.system(size: 11, weight: .bold))
            .monospacedDigit()
            .foregroundStyle(DS.badgeCountFg)
            .padding(.horizontal, 4)
            .frame(minWidth: 18, minHeight: 18)
            .background(Capsule().fill(DS.badgeCountBg))
            .lineLimit(1)
            .fixedSize()
    }
}

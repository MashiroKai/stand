// 桌面控制台壳（B-8 返工轮「设计对齐拉近」）：web 控制台桌面「消息」视图的
// 结构 1:1 复刻——三列浮动玻璃卡布局（图标栏 48 / 会话列表 208 / 主栏自适应，
// margin 16·4·10，radius 20，无列间分隔线），头部 50 玻璃浮条（标题居中 15/600），
// 输入条玻璃卡浮于消息流上（attach 36 圆 + 裸输入 14.5 + 发送 36 圆 #07c160 +
// 底部胶囊带）。规格源 = src/main/resources/web/{index.html,css/*,js/*}
// （2026-12-24 逐项提取，file:line 引证见 vault 回执差距清单）。
// 布局参照面：nav.css #activity-bar / sidebar.css #sidebar-panel / split.css
// #main / chat.css #header #chat / input.css #input-bar / friends.css 行族。
// 诚实面：web 未有的能力不臆造——图标栏非消息入口渲染为静置图标（面板未建），
// 未读徽标 = 点形态（计数数据面未接），列表列宽固定 208（拖拽调宽未接）。

import SwiftUI
import UniformTypeIdentifiers
import StandKitCore

// MARK: - 跨平台小件（iOS 详情气泡限宽 / 时间格式共用）

/// 气泡容器宽（web --ds-bubble-max-w 80% / tool 85% 的容器基准；由消息列
/// GeometryReader 注入，缺席 = 旧固定档 520/300）。
public struct BubbleContainerWidthKey: EnvironmentKey {
    public static let defaultValue: CGFloat? = nil
}

extension EnvironmentValues {
    public var bubbleContainerWidth: CGFloat? {
        get { self[BubbleContainerWidthKey.self] }
        set { self[BubbleContainerWidthKey.self] = newValue }
    }
}

/// 会话行时间格式（web timeFormat.js:69-123 档位逐项：今天 HH:mm / 昨天 HH:mm /
/// 本周 周X HH:mm / 今年 M月d日 HH:mm / 跨年全日期）。
public enum ConvTimeFormat {
    private static let hm: DateFormatter = { let f = DateFormatter(); f.dateFormat = "HH:mm"; return f }()
    private static let md: DateFormatter = { let f = DateFormatter(); f.dateFormat = "M月d日 HH:mm"; return f }()
    private static let full: DateFormatter = { let f = DateFormatter(); f.dateFormat = "yyyy年M月d日 HH:mm"; return f }()
    private static let weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"]

    public static func label(_ ms: Int64) -> String {
        guard ms > 0 else { return "" }
        let d = Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
        let cal = Calendar.current
        if cal.isDateInToday(d) { return hm.string(from: d) }
        if cal.isDateInYesterday(d) { return "昨天 " + hm.string(from: d) }
        if cal.isDate(d, equalTo: Date(), toGranularity: .year) {
            if cal.isDate(d, equalTo: Date(), toGranularity: .weekOfYear) {
                let wd = weekdays[cal.component(.weekday, from: d) - 1]
                return wd + " " + hm.string(from: d)
            }
            return md.string(from: d)
        }
        return full.string(from: d)
    }
}

// MARK: - 共享小件（跨平台：iOS 推移详情的 ComposerBar / 贴底 pill 同用）

/// 浮动玻璃卡（web 玻璃配方：--nf-glass-input-bg + blur(24) saturate(1.15) 的
/// 原生近似 = ultraThinMaterial 叠 glassFill 洗选 + 发丝边描边 + 浮影）。
struct GlassCard<Content: View>: View {
    var radius: CGFloat = DS.radius(named: "shell")
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .background(DS.glassFill, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(DS.glassBorder, lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.06), radius: 12, x: 0, y: 4)
    }
}

// MARK: - macOS 控制台壳

#if os(macOS)

public struct ConsoleShellView: View {
    let model: SessionListModel
    @State private var selectedId: String?
    @State private var sidebarVisible = true
    @State private var searchText = ""
    /// 详情模型缓存（会话 id → model；头部导出菜单与详情视图共用同一实例）。
    @State private var detailCache = DetailModelCache()

    private final class DetailModelCache {
        var dict: [String: SessionDetailModel] = [:]
    }

    public init(model: SessionListModel) {
        self.model = model
    }

    private var filtered: [MirroredSession] {
        guard !searchText.isEmpty else { return model.sessions }
        return model.sessions.filter {
            $0.name.localizedCaseInsensitiveContains(searchText)
                || ($0.lastPreview?.localizedCaseInsensitiveContains(searchText) ?? false)
        }
    }

    private var selectedSession: MirroredSession? {
        model.sessions.first { $0.id == selectedId }
    }

    /// 缓存命中优先（同会话复用同一详情模型实例——头部菜单与详情视图同源）。
    private func detailModel(for s: MirroredSession) -> SessionDetailModel {
        if let m = detailCache.dict[s.id] { return m }
        let m = model.makeDetailModel(session: s)
        detailCache.dict[s.id] = m
        return m
    }

    public var body: some View {
        ZStack {
            DS.bg.ignoresSafeArea()
            HStack(spacing: 0) {
                ActivityRailView()
                    .padding(.leading, 4)
                    .padding(.top, 16)
                    .padding(.bottom, 10)
                if sidebarVisible {
                    SessionListPanelView(
                        sessions: filtered,
                        selectedId: $selectedId,
                        searchText: $searchText,
                        totalCount: model.sessions.count)
                        .frame(width: 208)
                        .padding(.horizontal, 4)
                        .padding(.top, 16)
                        .padding(.bottom, 10)
                }
                mainPane
                    .padding(.leading, 6)
                    .padding(.trailing, 10)
                    .padding(.bottom, 10)
            }
        }
        .tint(DS.accent)
        .overlay(alignment: .bottom) { statusPill }
        .onChange(of: model.detailToOpen) { _, d in
            // E2E 脚手架/深链打开：覆盖选中（深链同时收横幅 = detailOpenedSink，
            // 由 makeDetailModel 之前的 openDeepLink 已触发；此处只负责选中面）。
            if let d { selectedId = d.id }
        }
        .task {
            model.reload()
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

    // MARK: 主栏（头部浮条 + 消息/输入浮层）

    private var mainPane: some View {
        VStack(spacing: 0) {
            ChatHeaderView(
                title: selectedSession?.name,
                sessionSelected: selectedSession != nil,
                detailModel: selectedSession.map { detailModel(for: $0) },
                onToggleSidebar: { withAnimation(.easeInOut(duration: 0.15)) { sidebarVisible.toggle() } },
                onRefresh: { Task { await model.refreshFromEngine() } },
                onCheckUpdates: { Task { await model.checkForUpdates() } })
                .padding(.top, 16)

            if let sel = selectedSession {
                SessionDetailView(
                    model: detailModel(for: sel),
                    shellEmbedded: true,
                    online: model.credentialConfigured,
                    safetyMode: sel.safetyMode)
                    .id(sel.id)
                    .onAppear { model.detailOpenedSink?(sel.id) }
            } else {
                // web 未选会话 = 空白面板 + 输入条照常挂载（空态面 ABSENT，逐项对齐）。
                ZStack {
                    Color.clear
                    ComposerBar(
                        text: .constant(""),
                        onSend: {}, onAttach: {},
                        online: model.credentialConfigured,
                        model: nil, safetyMode: nil, status: nil)
                        .disabled(true)
                        .allowsHitTesting(false)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var statusPill: some View {
        Group {
            if let status = model.statusText {
                Text(status)
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(DS.frameText)
                    .padding(.horizontal, DS.space(named: "s3"))
                    .padding(.vertical, DS.space(named: "small"))
                    .background(.ultraThinMaterial, in: Capsule())
                    .overlay(Capsule().strokeBorder(DS.glassBorder, lineWidth: 1))
                    .padding(.bottom, DS.space(named: "s6"))
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
    }
}

// MARK: - 图标栏（nav.css #activity-bar：48 宽 / 36 圆钮 / 选中仅背景）

struct ActivityRailView: View {
    var body: some View {
        GlassCard {
            VStack(spacing: DS.space(named: "s2")) {
                // 顶部落点让位系统红绿灯（hiddenTitleBar 后浮于左上）。
                Spacer().frame(height: 18)
                ZStack {
                    Circle().fill(DS.inputBg)
                    Text("S")
                        .font(DS.font(named: "title"))
                        .foregroundStyle(DS.text)
                }
                .frame(width: 36, height: 36)

                railIcon("bubble.left", active: true, label: "消息")
                railIcon("person.crop.circle", label: "联系人")
                railIcon("waveform", label: "录音")
                railIcon("shippingbox", label: "收藏")
                Spacer(minLength: 0)
                railIcon("doc.on.doc", label: "文件")
                railIcon("folder", label: "项目")
                railIcon("puzzlepiece.extension", label: "插件")
                railIcon("chart.bar", label: "用量")
                railIcon("gearshape", label: "设置")
            }
            .padding(.vertical, DS.space(named: "small"))
            .frame(width: 48)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("图标栏")
    }

    /// 选中态仅背景（nav.css:293-304）；非消息入口 = 静置图标（对应面板未建，
    /// 不做假按钮）。
    private func railIcon(_ symbol: String, active: Bool = false, label: String) -> some View {
        ZStack {
            if active {
                RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
                    .fill(DS.rowActive)
            }
            Image(systemName: symbol)
                .font(.system(size: 16))
                .foregroundStyle(DS.frameTextMuted)
        }
        .frame(width: 36, height: 36)
        .accessibilityLabel(active ? label : "\(label)（未开放）")
    }
}

// MARK: - 会话列表列（sidebar.css/friends.css 行族）

struct SessionListPanelView: View {
    let sessions: [MirroredSession]
    @Binding var selectedId: String?
    @Binding var searchText: String
    let totalCount: Int

    var body: some View {
        GlassCard {
            VStack(spacing: 0) {
                panelHeader
                searchField
                rowsList
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("会话列表")
    }

    /// 面板头：标题 13/500 muted + 0.5 字距，1px 发丝底边（sidebar.css:57-77）。
    private var panelHeader: some View {
        VStack(spacing: 0) {
            HStack {
                Text("消息")
                    .font(DS.font(named: "body").weight(.medium))
                    .foregroundStyle(DS.frameTextMuted)
                    .tracking(0.5)
                Spacer(minLength: 0)
                if totalCount > 0 {
                    Text("\(totalCount)")
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextDim)
                }
            }
            .padding(DS.space(named: "s3"))
            Rectangle()
                .fill(DS.glassBorder)
                .frame(height: 1)
        }
    }

    /// 搜索壳（searchField.css .sf-field：高 44→桌面紧凑档 36、radius 12、玻璃底）。
    private var searchField: some View {
        HStack(spacing: DS.space(named: "s2")) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 13))
                .foregroundStyle(DS.frameTextMuted)
            TextField("搜索会话", text: $searchText)
                .textFieldStyle(.plain)
                .font(DS.font(named: "body"))
                .foregroundStyle(DS.frameText)
        }
        .padding(.horizontal, DS.space(named: "s3"))
        .frame(height: 36)
        .background(searchFieldShape().fill(DS.glassFill))
        .overlay(searchFieldShape().strokeBorder(DS.glassBorder, lineWidth: 1))
        .padding(.horizontal, DS.space(named: "s2"))
        .padding(.top, DS.space(named: "s2"))
    }

    private func searchFieldShape() -> RoundedRectangle {
        RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
    }

    /// 列表滚动区（friends.css #fm-conversations：pad 4 8 10；行间无分隔线）。
    private var rowsList: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                ForEach(sessions) { s in
                    ConsoleSessionRow(
                        session: s,
                        isActive: s.id == selectedId)
                        .contentShape(Rectangle())
                        .onTapGesture { selectedId = s.id }
                }
            }
            .padding(.top, DS.space(named: "s1"))
            .padding(.bottom, DS.space(named: "s3"))
        }
        .padding(.horizontal, DS.space(named: "s2"))
    }
}

/// 会话行桌面壳（friends.css 行态面：选中 rowActive + inset 影 / 置顶 convPinnedBg /
/// hover 玻璃白；行内容 = SessionRow 共享解剖，pad 8·2·8·10 radius 10，行间无分隔线）。
struct ConsoleSessionRow: View {
    let session: MirroredSession
    let isActive: Bool
    @State private var hovering = false

    private var rowBackground: Color {
        if isActive { return DS.rowActive }
        if session.pinned == true { return DS.convPinnedBg }
        if hovering { return DS.rowHoverGlass }
        return .clear
    }

    var body: some View {
        SessionRow(session: session, isActive: isActive)
            .padding(EdgeInsets(top: DS.space(named: "s2"), leading: DS.space(named: "half"),
                                bottom: DS.space(named: "s2"), trailing: DS.space(named: "inline")))
            .background(
                RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
                    .fill(rowBackground)
                    .shadow(color: isActive ? .black.opacity(0.04) : .clear, radius: 1, x: 0, y: 1))
            .onHover { hovering = $0 }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("会话：\(session.name)")
            .accessibilityAddTraits(isActive ? .isSelected : [])
    }
}

// MARK: - 头部浮条（chat.css #header：高 50 玻璃 / 标题居中 15/600 / 右簇图标钮）

struct ChatHeaderView: View {
    let title: String?
    let sessionSelected: Bool
    /// 选中会话的详情模型（导出/导入与详情视图同实例；nil = 无会话）。
    let detailModel: SessionDetailModel?
    let onToggleSidebar: () -> Void
    let onRefresh: () -> Void
    let onCheckUpdates: () -> Void
    @State private var isImporting = false

    private var exportText: String {
        guard let dm = detailModel else { return "" }
        return ConversationExporter.markdown(sessionTitle: dm.title, messages: dm.messages)
    }

    var body: some View {
        GlassCard {
            ZStack {
                centerTitle
                actionsCluster
            }
            .frame(height: 50)
        }
        .importImporter(isPresented: $isImporting, detailModel: detailModel)
    }

    @ViewBuilder
    private var centerTitle: some View {
        if let title, !title.isEmpty {
            Text(title)
                .font(DS.font(named: "title"))
                .foregroundStyle(DS.frameTextBright)
                .lineLimit(1)
                .frame(maxWidth: 480)
        }
    }

    /// 头部簇（chat.css #header-actions-pill：左 sidebar-toggle / 右 刷新+更多）。
    private var actionsCluster: some View {
        HStack(spacing: DS.space(named: "s1")) {
            iconButton("sidebar.left", size: 14, label: "切换侧栏", action: onToggleSidebar)
            Spacer(minLength: 0)
            iconButton("arrow.clockwise", label: "刷新", action: onRefresh)
            moreMenu
        }
        .padding(.horizontal, DS.space(named: "s3"))
    }

    private var moreMenu: some View {
        Menu {
            menuItems
        } label: {
            Image(systemName: "ellipsis.circle")
                .font(.system(size: 14))
                .foregroundStyle(DS.frameTextMuted)
                .frame(width: 28, height: 28)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityLabel("更多")
    }

    @ViewBuilder
    private var menuItems: some View {
        if let dm = detailModel {
            ShareLink(item: exportText,
                      preview: SharePreview(ConversationExporter.fileName(sessionTitle: dm.title))) {
                Label("导出 Markdown 纪要", systemImage: "square.and.arrow.up")
            }
            .disabled(dm.messages.isEmpty)
            Button {
                isImporting = true
            } label: {
                Label("导入文本文件…", systemImage: "square.and.arrow.down")
            }
            Divider()
        }
        Button {
            onCheckUpdates()
        } label: {
            Label("检查更新", systemImage: "arrow.triangle.down.circle")
        }
    }

    /// 头部图标钮（chat.css #header-actions-pill：28×28 r6、svg 16 muted）。
    private func iconButton(_ symbol: String, size: CGFloat = 14, label: String,
                            action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size))
                .foregroundStyle(DS.frameTextMuted)
                .frame(width: 28, height: 28)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// 导入面（fileImporter 文本族 → 撰写框；与 iOS 详情同语义，落点 = 选中会话草稿）。
private extension View {
    @ViewBuilder
    func importImporter(isPresented: Binding<Bool>, detailModel: SessionDetailModel?) -> some View {
        if let dm = detailModel {
            self.fileImporter(isPresented: isPresented,
                              allowedContentTypes: [.plainText, .text,
                                                    UTType(filenameExtension: "md"),
                                                    UTType(filenameExtension: "markdown"),
                                                    UTType(filenameExtension: "log")].compactMap { $0 }) { result in
                guard case let .success(url) = result else { return }
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                guard let data = try? Data(contentsOf: url) else { return }
                let r = ImportedDraft.from(data: data, suggestedName: url.lastPathComponent)
                dm.composerDraft = r.text
            }
        } else {
            self
        }
    }
}

#endif

// MARK: - 输入条（input.css #input-bar：radius 20 玻璃 / attach 36 圆 / 裸输入
// 14.5 / 发送 36 圆 #07c160 / 底部胶囊带 mono 11）

struct ComposerBar: View {
    @Binding var text: String
    let onSend: () -> Void
    let onAttach: () -> Void
    let online: Bool
    /// 胶囊带数据（真实态展示，非控件）：模型名（最近 AI 行）/ 安全档 / 连接态。
    let model: String?
    let safetyMode: String?
    let status: String?

    private var canSend: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && online
    }

    var body: some View {
        GlassCard {
            VStack(spacing: DS.space(named: "hair")) {
                inputRow
                capsuleBand
            }
        }
    }

    /// 主行：attach + 裸输入 + 发送（input.css 内件序）。
    private var inputRow: some View {
        HStack(alignment: .bottom, spacing: DS.space(named: "s1")) {
            // 附件键（input.css .icon-btn#attach-btn：36 圆、paperclip 20）。
            Button(action: onAttach) {
                Image(systemName: "paperclip")
                    .font(.system(size: 15))
                    .foregroundStyle(DS.frameTextMuted)
                    .frame(width: 36, height: 36)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("附件")

            ZStack(alignment: .leading) {
                if text.isEmpty {
                    Text("输入消息…")
                        .font(DS.font(named: "bubble"))
                        .foregroundStyle(DS.frameTextMuted)
                        .padding(.leading, 13)
                        .allowsHitTesting(false)
                }
                TextField("", text: $text, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(DS.font(named: "bubble"))
                    .foregroundStyle(DS.text)
                    .lineLimit(1...6)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .onSubmit { if canSend { onSend() } }
            }
            .frame(minHeight: 36)

            // 发送键（design-system.css #send-btn：36 正圆 #07c160 / 白 send 图标；
            // 空正文禁用不变色 = web 语义）。
            Button(action: onSend) {
                Image(systemName: "paperplane.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 36, height: 36)
                    .background(Circle().fill(DS.accent))
                    .overlay(Circle().strokeBorder(DS.accentHover, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .disabled(!canSend)
            .accessibilityLabel("发送")
        }
        .padding(DS.space(named: "small"))
    }

    /// 胶囊带（composerCapsules：状态 72×22 / 安全档 / 模型右贴；mono 11）。
    @ViewBuilder
    private var capsuleBand: some View {
        HStack(spacing: DS.space(named: "s1")) {
            if let status {
                capsule {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(online ? DS.statusSuccess : DS.statusError)
                            .frame(width: 6, height: 6)
                        Text(status)
                    }
                    .frame(width: 64)
                }
            }
            if let safetyMode, !safetyMode.isEmpty {
                capsule {
                    HStack(spacing: 3) {
                        Image(systemName: "shield").font(.system(size: 9))
                        Text("安全档 \(safetyMode)")
                    }
                }
            }
            Spacer(minLength: 0)
            if let model, !model.isEmpty {
                capsule {
                    Text(model)
                        .lineLimit(1)
                        .frame(maxWidth: 150, alignment: .leading)
                }
            }
        }
        .padding(.horizontal, DS.space(named: "s2"))
        .padding(.bottom, DS.space(named: "small"))
    }

    /// 基座胶囊（sidebar.css .mchain-chip：mono 11、etched 底、sapphire 10% 边、全圆角 11）。
    private func capsule<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: 0) {
            content()
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(DS.frameText)
                .padding(.horizontal, DS.space(named: "s2"))
                .frame(height: 22, alignment: .center)
        }
        .background(DS.etchedBg, in: Capsule())
        .overlay(Capsule().strokeBorder(DS.injected.opacity(0.10), lineWidth: 1))
        .fixedSize(horizontal: true, vertical: true)
    }
}

// MARK: - 滚动贴底 pill（scrollPill.js .scroll-new-pill：28 高玻璃全圆角居中）

struct ScrollBottomPill: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: DS.space(named: "s1")) {
                Image(systemName: "arrow.down")
                    .font(.system(size: 11, weight: .medium))
                Text("回到底部")
                    .font(DS.font(named: "hint").weight(.medium))
            }
            .foregroundStyle(DS.frameText)
            .padding(.horizontal, DS.space(named: "s3"))
            .frame(height: 28)
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(Capsule().strokeBorder(DS.glassBorder, lineWidth: 1))
            .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("回到底部")
    }
}

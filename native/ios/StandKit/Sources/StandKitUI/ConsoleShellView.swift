// 桌面控制台壳（B-8 返工轮「设计对齐拉近」→ B-9「图标栏面板本体 + 未读计数数据面」）：
// web 控制台桌面「消息」视图的结构 1:1 复刻——三列浮动玻璃卡布局（图标栏 48 / 会话
// 列表 208 / 主栏自适应，margin 16·4·10，radius 20，无列间分隔线），头部 50 玻璃浮条
// （标题居中 15/600），输入条玻璃卡浮于消息流上（attach 36 圆 + 裸输入 14.5 + 发送
// 36 圆 #07c160 + 底部胶囊带）。规格源 = src/main/resources/web/{index.html,css/*,js/*}
// （2026-12-24 逐项提取，file:line 引证见 vault 回执差距清单）。
// 布局参照面：nav.css #activity-bar / sidebar.css #sidebar-panel / split.css
// #main / chat.css #header #chat / input.css #input-bar / friends.css 行族。
// B-9 新增：①图标栏八入口面板本体（侧栏换面 contacts/recordings/favorites/files +
// 主栏画布页 projects/plugins + 居中浮层 usage/settings——面板视图见 ConsolePanels.swift，
// 取数走 Core EnginePanelAPI 契约与 WS listDir 腿）；②未读计数数据面（引擎 wire 对
// bot 会话只有 hasUnread 布尔——计数按 web botUnread.js 同规则在客户端累计：
// 列表基线 1 / done 收口增量 / askUser 去重 / 打开清零 + POST /read；行徽标 18px
// 计数 pill 99+ 上限 + rail 消息/联系人/录音徽标）。
// 诚实面：web 未有的能力不臆造——面板内未接能力（录制/导入/新建/配置编辑/热力图）
// 禁用或占位，不做假数据（逐项见 ConsolePanels.swift 头注与 vault 回执差距清单）。

import SwiftUI
import UniformTypeIdentifiers
import StandKitCore
#if canImport(AppKit)
import AppKit
#endif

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

// MARK: - 图标栏入口注册表（B-9；web activityBar.js sidePanels + canvas 页签 + 浮层）

/// 图标栏入口（web 拓扑：contacts/recordings/favorites/files = 侧栏换面
/// #panel-*；projects/plugins = 主栏画布页签；usage/settings = 居中浮层——
/// activityBar.js:292-356 注册表 + index.html:744-750 按钮 id 同构）。
enum RailPanel: String, CaseIterable, Hashable {
    case messages, contacts, recordings, favorites, files
    case projects, plugins
    case usage, settings

    enum Zone { case sidebar, tab, overlay }

    var zone: Zone {
        switch self {
        case .messages, .contacts, .recordings, .favorites, .files: return .sidebar
        case .projects, .plugins: return .tab
        case .usage, .settings: return .overlay
        }
    }

    var label: String {
        switch self {
        case .messages: return "消息"
        case .contacts: return "联系人"
        case .recordings: return "录音"
        case .favorites: return "收藏"
        case .files: return "文件"
        case .projects: return "项目"
        case .plugins: return "插件"
        case .usage: return "用量"
        case .settings: return "设置"
        }
    }

    var symbol: String {
        switch self {
        case .messages: return "bubble.left"
        case .contacts: return "person.crop.circle"
        case .recordings: return "waveform"
        case .favorites: return "shippingbox"
        case .files: return "doc.on.doc"
        case .projects: return "folder"
        case .plugins: return "puzzlepiece.extension"
        case .usage: return "chart.bar"
        case .settings: return "gearshape"
        }
    }
}

// MARK: - 头部右簇动作（B-10 ②：web header-actions-pill + canvas-toggle——
// index.html:876-910：search / temp-bg-tasks / voice / reminder + canvas）

/// 头部右簇动作（搜索/后台任务/语音/定时 = header-actions-pill 内件序；画布 = 独立钮）。
enum HeaderAction: String, CaseIterable {
    case search, bgTasks, voice, reminder, canvas

    var symbol: String {
        switch self {
        case .search: return "magnifyingglass"
        case .bgTasks: return "terminal"
        case .voice: return "speaker.wave.2"
        case .reminder: return "clock"
        case .canvas: return "sidebar.right"
        }
    }

    var label: String {
        switch self {
        case .search: return "搜索"
        case .bgTasks: return "后台任务"
        case .voice: return "语音"
        case .reminder: return "定时任务"
        case .canvas: return "画布"
        }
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

    // MARK: B-9 面板态（图标栏八入口 + 主栏画布页 + 居中浮层；面板模型 = ConsolePanels.swift）
    @State private var activePanel: RailPanel = .messages
    @State private var openTabs: [RailPanel] = []
    @State private var activeTab: RailPanel?
    @State private var overlayPanel: RailPanel?
    @State private var contactsModel = ContactsPanelModel()
    @State private var recordingsModel = RecordingsPanelModel()
    @State private var favoritesModel = FavoritesPanelModel()
    @State private var filesModel = FilesPanelModel()
    @State private var projectsModel = ProjectsPanelModel()
    @State private var pluginsModel = PluginsPanelModel()
    @State private var usageModel = UsagePanelModel()
    @State private var settingsModel = SettingsPanelModel()

    // MARK: B-10 头部右簇（搜索/定时真功能面 + 后台任务/语音/画布诚实占位）
    @State private var headerPanel: HeaderAction?
    @State private var searchModel = SessionSearchModel()
    @State private var tasksModel = HeaderTasksModel()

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
                ActivityRailView(
                    activePanel: activePanel,
                    activeTab: activeTab,
                    overlayPanel: overlayPanel,
                    sidebarVisible: sidebarVisible,
                    unreadTotal: model.totalUnread,
                    contactsBadge: contactsModel.badgeCount,
                    recordingsBadge: recordingsModel.badgeCount,
                    onRail: railClick)
                    .padding(.leading, 4)
                    .padding(.top, 16)
                    .padding(.bottom, 10)
                if sidebarVisible {
                    sidebarPanel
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
        .overlay { overlayPanelContent.zIndex(10) }
        .overlay { headerOverlay.zIndex(11) }
        .onChange(of: model.detailToOpen) { _, d in
            // E2E 脚手架/深链打开：覆盖选中（深链同时收横幅 = detailOpenedSink，
            // 由 makeDetailModel 之前的 openDeepLink 已触发；此处只负责选中面）。
            if let d { selectedId = d.id }
        }
        .onChange(of: selectedId) { _, new in
            // B-9 未读面：选中变化 = 聚焦转移（该会话不再计未读增量）+ 打开清零
            //（web open → count=0 + POST /api/sessions/{id}/read 同语义）。
            model.setFocusedSession(new)
            if let id = new { model.markSessionOpened(id) }
        }
        .task {
            model.reload()
            Task { await model.observeListLive() }
            configurePanels()
            applyE2EAutoPanel()
            applyE2EAutoHeader()
            // B-11 E2E 脚手架：注入路径导入真腿 + 直录自动起腿（面板装配后串行触发；
            // 缺席零开销）。
            Task {
                await recordingsModel.applyE2EImportIfNeeded()
                await recordingsModel.applyE2ECaptureIfNeeded()
            }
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
        // 面板激活取数（web MutationObserver .active 钩子 / rail 点击同语义：
        // 切到哪块面板拉哪块的数据；消息面板 = 镜像已有，无网络腿）。
        .task(id: activePanel) { await activateSidebarPanel() }
        .task(id: overlayPanel) {
            if overlayPanel == .usage { await usageModel.reload() }
        }
    }

    // MARK: 主栏（画布页签条 + 会话/项目/插件页）

    /// 主栏三态：无画布页 = 会话面（头部浮条 + 详情/输入空态）；projects/plugins
    /// 页开 = 页签条 + 对应页（web canvas openTab 同拓扑；会话签 = 关页回会话面）。
    private var mainPane: some View {
        VStack(spacing: 0) {
            if activeTab != nil {
                CanvasTabBar(
                    openTabs: openTabs,
                    activeTab: activeTab,
                    onSelect: { p in activeTab = p },
                    onClose: { p in closeTab(p) })
                    .padding(.top, 16)
            }
            switch activeTab {
            case .projects:
                ProjectsPageView(model: projectsModel)
            case .plugins:
                PluginsPageView(model: pluginsModel)
            default:
                chatPane
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// 会话面（B-8 形态 + B-10 头部右簇/画布右栏）。
    private var chatPane: some View {
        HStack(spacing: DS.space(named: "s1")) {
            VStack(spacing: 0) {
                ChatHeaderView(
                    title: selectedSession?.name,
                    sessionSelected: selectedSession != nil,
                    detailModel: selectedSession.map { detailModel(for: $0) },
                    onToggleSidebar: { withAnimation(.easeInOut(duration: 0.15)) { sidebarVisible.toggle() } },
                    onRefresh: { Task { await model.refreshFromEngine() } },
                    onCheckUpdates: { Task { await model.checkForUpdates() } },
                    onHeaderAction: { headerAction($0) })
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
            // B-10 画布右栏（web canvas-open 右栏同位；本体未建 = 诚实空态）。
            if headerPanel == .canvas {
                CanvasPlaceholderPanel {
                    headerPanel = nil
                }
                .padding(.top, 16)
                .padding(.bottom, 10)
                .transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// 头部右簇动作（搜索/定时 = 真功能浮层；后台任务/语音 = 诚实占位浮层；画布 = 右栏切换）。
    private func headerAction(_ a: HeaderAction) {
        switch a {
        case .canvas:
            withAnimation(.easeInOut(duration: 0.15)) {
                headerPanel = (headerPanel == .canvas) ? nil : .canvas
            }
            NSLog("B10HEADER opened=\(a.rawValue)")
            return
        case .reminder:
            headerPanel = .reminder
            Task { await tasksModel.reload(sessionId: model.activeId ?? model.sessions.first?.id) }
        default:
            headerPanel = a
        }
        NSLog("B10HEADER opened=\(a.rawValue)")
    }

    /// 头部右簇浮层（居中玻璃卡；Esc/关闭钮收）。
    @ViewBuilder
    private var headerOverlay: some View {
        switch headerPanel {
        case .search:
            SessionSearchOverlayView(
                model: searchModel,
                onOpenSession: { sid in
                    selectedId = sid
                    headerPanel = nil
                },
                onClose: { headerPanel = nil })
        case .reminder:
            HeaderTasksOverlayView(model: tasksModel) { headerPanel = nil }
        case .bgTasks:
            HeaderPlaceholderOverlayView(
                icon: "terminal",
                title: "后台任务",
                detail: "web 后台智能体合并面板（bg-dropdown）的引擎帧面原生未接——\n本批不造假数据，面板本体登记后续批次。",
                onClose: { headerPanel = nil })
        case .voice:
            HeaderPlaceholderOverlayView(
                icon: "speaker.wave.2",
                title: "语音",
                detail: "web 语音输出走浏览器 TTS（/api/tts + transcribe WS）——\n原生语音引擎面未建，本批诚实占位。",
                onClose: { headerPanel = nil })
        default:
            EmptyView()
        }
    }

    // MARK: 侧栏换面（web sidebar.css .panel/.active：一次一块，208 框不动）

    @ViewBuilder
    private var sidebarPanel: some View {
        switch activePanel {
        case .messages:
            SessionListPanelView(
                sessions: filtered,
                selectedId: $selectedId,
                searchText: $searchText,
                totalCount: model.sessions.count)
        case .contacts:
            ContactsPanelView(model: contactsModel)
        case .recordings:
            RecordingsPanelView(model: recordingsModel)
        case .favorites:
            FavoritesPanelView(model: favoritesModel)
        case .files:
            FilesPanelView(model: filesModel)
        default:
            EmptyView()
        }
    }

    // MARK: 居中浮层（web usage.css #usage-overlay / settings-overlay：容器无压暗，
    // 玻璃卡居中；Esc/背板点击关闭）

    @ViewBuilder
    private var overlayPanelContent: some View {
        switch overlayPanel {
        case .usage:
            UsageOverlayView(model: usageModel) { overlayPanel = nil }
        case .settings:
            SettingsOverlayView(model: settingsModel) { overlayPanel = nil }
        default:
            EmptyView()
        }
    }

    // MARK: 图标栏点击（web activityBar.js onPanelButtonClick 261-272 同语义：
    // 侧栏面板再点同块 = 收起侧栏；页签 = 开/激活画布页；浮层 = 开/关）

    private func railClick(_ p: RailPanel) {
        switch p.zone {
        case .sidebar:
            if sidebarVisible && activePanel == p {
                withAnimation(.easeInOut(duration: 0.15)) { sidebarVisible = false }
            } else {
                activePanel = p
                withAnimation(.easeInOut(duration: 0.15)) { sidebarVisible = true }
            }
        case .tab:
            if !openTabs.contains(p) { openTabs.append(p) }
            activeTab = p
        case .overlay:
            overlayPanel = (overlayPanel == p) ? nil : p
        }
    }

    private func closeTab(_ p: RailPanel) {
        openTabs.removeAll { $0 == p }
        if activeTab == p { activeTab = nil }
    }

    /// 面板激活取数（面板模型 reload；录音面板激活 = 阅当刻 completed → seen 落 kv）。
    private func activateSidebarPanel() async {
        switch activePanel {
        case .contacts:
            await contactsModel.reload()
        case .recordings:
            await recordingsModel.reload()
            recordingsModel.panelShown()
        case .favorites:
            await favoritesModel.reload()
        case .files:
            await filesModel.loadRoot(
                sessionId: model.activeId ?? model.sessions.first?.id)
        default:
            break
        }
    }

    /// 面板装配（App 壳注入面一次接线：api/凭据态/kv 读写/WS 通道/本机事实）。
    private func configurePanels() {
        let hasCred = model.credentialConfigured
        contactsModel.configure(api: model.panelAPI, hasCredential: hasCred)
        recordingsModel.configure(
            api: model.panelAPI, hasCredential: hasCred,
            kvGet: { key in model.state(key) },
            kvSet: { key, value in model.setState(key, value: value) })
        // B-11 E2E 脚手架：录音导入真腿注入路径 + 直录自动起腿（App 壳从 env 装配）。
        recordingsModel.e2eImportPath = model.e2eRecImportPath
        recordingsModel.e2eCaptureStart = model.e2eRecCapture
        // B-12 E2E 脚手架：多 chunk 直录腿参数（分块秒数 0.5…5 夹取 + 自动收音毫秒）。
        recordingsModel.e2eChunkSeconds = RecordingsPanelModel.parseChunkSeconds(model.e2eRecChunkSecs)
        recordingsModel.e2eCaptureMs = RecordingsPanelModel.parseCaptureMs(model.e2eRecCaptureMs)
        // B-12 E2E 脚手架：usage 分时曲线自动点开腿。
        usageModel.e2eCurveAuto = model.e2eUsageCurve
        // B-13 E2E 脚手架：usage 模型级联 + 点格下钻自动腿（env → 面板模型转发）。
        usageModel.e2eCascadeAuto = model.e2eUsageCascade
        usageModel.e2eDrillAuto = model.e2eUsageDrill
        favoritesModel.configure(api: model.panelAPI, hasCredential: hasCred)
        filesModel.configure(wsChannel: model.wsChannel, liveEngine: model.liveEngine)
        projectsModel.configure(api: model.panelAPI, hasCredential: hasCred)
        pluginsModel.configure(api: model.panelAPI, hasCredential: hasCred)
        usageModel.configure(api: model.panelAPI, hasCredential: hasCred)
        settingsModel.configure(
            appearance: Self.currentAppearanceLabel(),
            appVersion: model.appVersion,
            credentialConfigured: hasCred,
            engineEndpoint: model.engineEndpoint)
        // B-10 头部右簇：搜索 = 镜像检索闭包；定时 = WS 通道 + 分发面。
        searchModel.search = { model.searchMessages(query: $0) }
        tasksModel.configure(wsChannel: model.wsChannel, liveEngine: model.liveEngine)
    }

    /// E2E 脚手架（B-10）：STANDKIT_E2E_HEADER=search|tasks|voice|bgTasks|canvas
    /// 自动开头部右簇浮层（simctl 无法注入点按；缺席 = 零开销）。
    private func applyE2EAutoHeader() {
        guard let name = model.e2eAutoHeader, !name.isEmpty else { return }
        guard let a = HeaderAction(rawValue: name) else {
            NSLog("B10HEADER unknown=\(name)")
            return
        }
        headerAction(a)
    }

    /// E2E 脚手架（B-9）：STANDKIT_E2E_PANEL=<railId> 自动开面板（simctl 无法注入
    /// 点按；缺席 = 零开销）。读数行 B9PANEL 供截图腿等待。
    private func applyE2EAutoPanel() {
        guard let name = model.e2eAutoPanel, !name.isEmpty else { return }
        guard let p = RailPanel(rawValue: name) else {
            NSLog("B9PANEL unknown=\(name)")
            return
        }
        switch p.zone {
        case .sidebar:
            activePanel = p
            sidebarVisible = true
        case .tab:
            if !openTabs.contains(p) { openTabs.append(p) }
            activeTab = p
        case .overlay:
            overlayPanel = p
        }
        NSLog("B9PANEL opened=\(name)")
    }

    /// 外观档读数（设置浮层「外观」行的本机真实值）。
    static func currentAppearanceLabel() -> String? {
        #if canImport(AppKit)
        guard NSApp != nil else { return nil }
        switch NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) {
        case .darkAqua: return "深色"
        case .aqua: return "浅色"
        default: return "跟随系统"
        }
        #else
        return nil
        #endif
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

// MARK: - 图标栏（nav.css #activity-bar：48 宽 / 36 圆钮 / 选中仅背景 + 计数徽标）

/// 图标栏（B-9 交互化：八入口接真实面板——点击语义 = web activityBar.js
/// onPanelButtonClick（侧栏换面/画布页签/浮层开关）；徽标 = .activity-badge 计数
/// pill（friends.css:6-13 top -3 right -3）：消息 = 未读总和 / 联系人 = 入站请求 /
/// 录音 = completed 未阅；active 态 = 仅背景变（nav.css:299-304）+ 字转 bright）。
struct ActivityRailView: View {
    let activePanel: RailPanel
    let activeTab: RailPanel?
    let overlayPanel: RailPanel?
    let sidebarVisible: Bool
    let unreadTotal: Int
    let contactsBadge: Int
    let recordingsBadge: Int
    let onRail: (RailPanel) -> Void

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

                railButton(.messages, badge: unreadTotal)
                railButton(.contacts, badge: contactsBadge)
                railButton(.recordings, badge: recordingsBadge)
                railButton(.favorites)
                Spacer(minLength: 0)
                railButton(.files)
                railButton(.projects)
                railButton(.plugins)
                railButton(.usage)
                railButton(.settings)
            }
            .padding(.vertical, DS.space(named: "small"))
            .frame(width: 48)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("图标栏")
    }

    private func isActive(_ p: RailPanel) -> Bool {
        switch p.zone {
        case .sidebar: return sidebarVisible && activePanel == p
        case .tab: return activeTab == p
        case .overlay: return overlayPanel == p
        }
    }

    /// 圆钮（36×36 r10；active = rowActive 底 + bright 字；徽标溢出钮右上角）。
    private func railButton(_ panel: RailPanel, badge: Int = 0) -> some View {
        let active = isActive(panel)
        return Button {
            onRail(panel)
        } label: {
            ZStack(alignment: .topTrailing) {
                if active {
                    RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
                        .fill(DS.rowActive)
                }
                Image(systemName: panel.symbol)
                    .font(.system(size: 16))
                    .foregroundStyle(active ? DS.frameTextBright : DS.frameTextMuted)
                if badge > 0 {
                    CountBadge(count: badge)
                        .offset(x: 12, y: -9)
                }
            }
            .frame(width: 36, height: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(panel.isActiveLabel(active: active))
    }
}

extension RailPanel {
    /// 无障碍标签（消息 =「消息 + N 条未读」；其余 = 面板名）。
    func isActiveLabel(active: Bool) -> String {
        switch self {
        case .messages:
            return active ? "消息（当前）" : "消息"
        default:
            return label
        }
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
    /// B-10 头部右簇（搜索/后台任务/语音/定时/画布）。
    var onHeaderAction: ((HeaderAction) -> Void)? = nil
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

    /// 头部簇（chat.css #header-actions-pill：左 sidebar-toggle / 右
    /// 搜索+后台任务+语音+定时+画布（B-10 五钮，index.html:876-910 内件序）+ 刷新+更多）。
    private var actionsCluster: some View {
        HStack(spacing: DS.space(named: "s1")) {
            iconButton("sidebar.left", size: 14, label: "切换侧栏", action: onToggleSidebar)
            Spacer(minLength: 0)
            if let onHeaderAction {
                ForEach(HeaderAction.allCases, id: \.self) { a in
                    iconButton(a.symbol, size: 14, label: a.label) { onHeaderAction(a) }
                }
                Rectangle()
                    .fill(DS.glassBorder)
                    .frame(width: 1, height: 16)
            }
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

// 会话列表模型（A 稿 :194 契约①：状态读写不进视图）。
// 离线先读：reload() 只读本地镜像（零网络，秒出）；refreshFromEngine() 是 B-1 的
// 在线腿接缝——本批 api == nil 时不发请求、只更新状态行。
// B-3：live 会话列表（sessionList 推帧 → LiveUpdateEngine upsert 镜像 → "" 通道
// → 本模型 reload）；附件存取（AttachmentStore 共享面）随详情模型下发。

import Foundation
import StandKitCore

@MainActor
@Observable
public final class SessionListModel {
    public private(set) var sessions: [MirroredSession] = []
    public private(set) var activeId: String?
    /// 状态行文案（离线/错误/上次拉取时间），空 = 无事。
    public private(set) var statusText: String?

    /// B-0 为 nil（纯离线）；B-1 接真引擎后注入。
    private var sync: SessionSyncEngine?
    /// B-2 发件箱（发送先写本地 + 重连补发）；nil = 纯离线形态（无发送面）。
    private var outbox: OutboxEngine?
    /// B-3 live 更新引擎（sessionList 推帧 + 详情流式）；nil = 无 live 面。
    private var live: LiveUpdateEngine?
    /// B-3 附件解析（票签发 + 内容寻址拉取）；nil = 纯离线（只吃磁盘缓存）。
    public let attachmentResolver: MediaAttachmentResolver?
    /// 附件存取（共享面：详情模型间内存命中复用）。
    public let attachmentStore: AttachmentStore
    private let mirror: SessionMirror
    /// 凭据是否已配置（App 壳按 EngineConfig.hasCredential 注入）。
    /// 未配置 = 显式降级态：不发注定 403 的请求，状态行如实说。
    public var credentialConfigured: Bool
    /// E2E 脚手架（B-1）：设了就说明要自动打开某会话详情（simctl 无法注入点按）。
    /// 值 = 会话 id；由 App 壳从环境变量 STANDKIT_E2E_OPEN_DETAIL 装配，缺席 = nil。
    public var autoOpenDetailId: String?
    /// E2E 脚手架（B-2）：置位 = 自动打开的详情里自动撤回最后一行（占位可见性腿）。
    /// App 壳从 STANDKIT_E2E_RECALL 装配；经 makeDetailModel 传给详情模型。
    public var e2eAutoRecallDetail = false

    /// E2E 脚手架（B-10）：回合折叠腿模式（"expand" = 详情全摘要行展开；随详情下发）。
    public var e2eTurnDetail: String?
    /// E2E 脚手架（B-3）：置位 = 自动打开的详情跑滚动性能探针（读数落盘）。
    public var e2ePerfProbe = false
    /// 解析后的待开详情（reload 时从镜像解析 autoOpenDetailId）；视图绑定 navigationDestination。
    public private(set) var detailToOpen: MirroredSession?
    /// 待预填撰写文本（B-4 导入/分享腿：fileImporter、深链 compose、分享收件箱 drain
    /// 共用；详情工厂消费后清空）。
    public var pendingComposerText: String?
    /// B-5 检查更新面（清单槽位读数；App 壳按环境变量装配，缺席 = nil）。
    public var updateChecker: UpdateChecker?
    /// B-9 面板数据面（图标栏八面板取数走同一引擎 API 契约；nil = 纯离线形态，
    /// 面板显式降级空态）。App 壳装配；面板模型经 configure 注入。
    public var panelAPI: (any EngineAPI)?
    /// B-9 文件面板 WS 通道（listDir/dirListing 取数腿；nil = 无通道态）。
    public var wsChannel: EngineSendChannel?
    /// B-9 未读计数的 live 消费面（聚焦写入转发；nil = 纯离线）。
    public private(set) var liveEngine: LiveUpdateEngine?
    /// B-9 E2E 脚手架：STANDKIT_E2E_PANEL=<railId> 自动开图标栏面板（缺席 = nil）。
    public var e2eAutoPanel: String?
    /// E2E 脚手架（B-10）：STANDKIT_E2E_HEADER=search|tasks|voice|canvas 自动开头部右簇浮层。
    public var e2eAutoHeader: String?
    /// E2E 脚手架（B-11）：STANDKIT_E2E_REC_IMPORT=<abs path> 绕过文件选择器走真导入腿。
    public var e2eRecImportPath: String?
    /// E2E 脚手架（B-11）：STANDKIT_E2E_REC_CAPTURE=1 自动起直录腿（真 POST /captures）。
    public var e2eRecCapture = false
    /// E2E 脚手架（B-12）：STANDKIT_E2E_REC_CHUNK_SECS 直录分块秒数（0.5…5）。
    public var e2eRecChunkSecs = ""
    /// E2E 脚手架（B-12）：STANDKIT_E2E_REC_CAPTURE_MS 自动收音毫秒（0 = 手动）。
    public var e2eRecCaptureMs = ""
    /// E2E 脚手架（B-12）：STANDKIT_E2E_USAGE_CURVE=1 热力图落位后自动点开当日分时曲线。
    public var e2eUsageCurve = false
    /// E2E 脚手架（B-13 ①）：STANDKIT_E2E_USAGE_CASCADE=1 选项落位后自动走模型级联
    /// （先 provider 后 model；App 壳从 env 装配，经 ConsoleShellView 转发）。
    public var e2eUsageCascade = false
    /// E2E 脚手架（B-13 ②）：STANDKIT_E2E_USAGE_DRILL=1 分时曲线就位后自动开点格下钻。
    public var e2eUsageDrill = false
    /// B-9 设置浮层「引擎地址」行（host:port 字符串，不含任何凭据；App 壳装配）。
    public var engineEndpoint: String?
    /// B-9 录音面板已阅集 kv 读（sync_state；web nebflow_recording_seen_v1 同位）。
    public func state(_ key: String) -> String? {
        (try? mirror.state(key)) ?? nil
    }
    public func setState(_ key: String, value: String) {
        try? mirror.setState(key, value: value)
    }
    /// 本机版本（CFBundleShortVersionString，App 壳传入；测试面传字面量）。
    public var appVersion: String = "0.0.0"
    /// 详情打开回调（B-8 桌面通知面：进详情收横幅 = NotificationRouter.clear。
    /// App 壳装配；nil = 无动作。视图侧在详情真正出现时调用——双栏选中变化与
    /// 推移导航两形态共用）。
    public var detailOpenedSink: ((String) -> Void)?

    public init(storeURL: URL, sync: SessionSyncEngine? = nil, credentialConfigured: Bool = false) throws {
        let store = try SQLiteStore(url: storeURL)
        self.mirror = try SessionMirror(store: store)
        self.sync = sync
        self.credentialConfigured = credentialConfigured
        self.attachmentResolver = nil
        self.attachmentStore = AttachmentStore(resolver: nil)
    }

    /// 供 App 壳/测试/预览注入既有镜像（App 首启先建镜像后建模型时用）。
    public init(mirror: SessionMirror, sync: SessionSyncEngine? = nil, credentialConfigured: Bool = false,
                outbox: OutboxEngine? = nil, live: LiveUpdateEngine? = nil,
                attachmentResolver: MediaAttachmentResolver? = nil) {
        self.mirror = mirror
        self.sync = sync
        self.credentialConfigured = credentialConfigured
        self.outbox = outbox
        self.live = live
        self.attachmentResolver = attachmentResolver
        self.attachmentStore = AttachmentStore(resolver: attachmentResolver)
    }

    /// 深链开会话（B-4）：置 autoOpenDetailId 并**强制解析**——已开详情时切换目标
    ///（reload 的解析只补 nil，深链需要覆盖语义）。B-8：进详情即收横幅（sink 可缺席）。
    public func openDeepLink(sessionId: String) {
        autoOpenDetailId = sessionId
        if sessions.isEmpty { reload() }
        detailToOpen = sessions.first { $0.id == sessionId }
        if detailToOpen != nil { detailOpenedSink?(sessionId) }
    }

    /// B-2 发件箱注入（App 壳装配 WS 通道后调用；纯离线形态不注入）。
    public func attachOutbox(_ engine: OutboxEngine) {
        outbox = engine
    }

    /// B-3 live 引擎注入。
    public func attachLive(_ engine: LiveUpdateEngine) {
        live = engine
        liveEngine = engine
    }

    /// B-9 聚焦会话写入（详情正在看 = 该会话不计未读增量；nil = 无聚焦）。
    public func setFocusedSession(_ id: String?) {
        liveEngine?.setFocusedSession(id)
    }

    /// B-9 打开会话（web open → count=0 + POST /read 同语义）：镜像清计数（布尔
    /// 归零供即时渲染）+ 引擎已读回执 best-effort（失败只影响下次重启的布尔基线，
    /// 不影响本地态；无凭据/离线 = 跳过网络腿）。
    public func markSessionOpened(_ sessionId: String) {
        try? mirror.clearUnread(sessionId: sessionId)
        reload()
        guard let sync, credentialConfigured else { return }
        Task { [weak self] in
            guard let self, let sync = self.sync else { return }
            try? await sync.api.markSessionRead(sessionId: sessionId)
        }
    }

    /// 未读计数总和（消息图标栏徽标 = web totalUnread 同口径：镜像计数求和）。
    public var totalUnread: Int {
        sessions.reduce(0) { $0 + $1.unreadCount }
    }

    /// 跨会话消息检索（B-10 头部「搜索」数据面）：镜像 LIKE 查询收口（状态读写
    /// 不进视图——搜索视图经本访问器取数；query 空白 = 空结果）。
    public func searchMessages(query: String, limit: Int = 50) -> [SessionMirror.SearchHit] {
        (try? mirror.searchMessages(query: query, limit: limit)) ?? []
    }

    /// 本地镜像重读（离线先读腿，零网络）。
    public func reload() {
        do {
            sessions = try mirror.sessions()
            activeId = try mirror.state("active_id")
        } catch {
            statusText = "本地库读取失败：\(error)"
            return
        }
        if detailToOpen == nil, let id = autoOpenDetailId {
            detailToOpen = sessions.first { $0.id == id }
        }
    }

    /// live 会话列表消费（"" 通道 = sessionList 推帧已 upsert 镜像 → 重读）。
    /// 列表 .task 常驻循环；视图消失 = 任务取消 = 流迭代退出。
    public func observeListLive() async {
        guard let live else { return }
        for await sid in live.changes where sid.isEmpty {
            reload()
        }
    }

    /// 详情模型工厂（视图只取模型，不碰镜像/同步细节）。
    public func makeDetailModel(session: MirroredSession) -> SessionDetailModel {
        let detail = SessionDetailModel(
            mirror: mirror,
            sync: sync,
            outbox: outbox,
            live: live,
            attachmentStore: attachmentStore,
            sessionId: session.id,
            title: session.name)
        detail.e2eAutoRecall = e2eAutoRecallDetail
        detail.e2ePerfProbe = e2ePerfProbe
        // B-10 回合折叠腿：STANDKIT_E2E_TURN=expand 随详情下发。
        detail.e2eTurnMode = e2eTurnDetail
        // B-4 导入/分享腿：待预填文本随详情下发（一次性消费）。
        if let pending = pendingComposerText {
            detail.pendingComposerText = pending
            pendingComposerText = nil
        }
        return detail
    }

    /// 在线刷新腿（B-1 接真引擎）。三态显式降级（镜像数据永不因网络失败被清）：
    ///   · 无同步引擎（B-0 形态）→「离线：显示本地镜像」；
    ///   · 有引擎但未配置凭据 →「未配置引擎凭据」且**不发请求**（注定 403）；
    ///   · 已配置凭据 → 真连引擎；失败 →「引擎不可达」并保留本地镜像。
    public func refreshFromEngine() async {
        guard let sync else {
            statusText = "离线：显示本地镜像数据"
            return
        }
        guard credentialConfigured else {
            statusText = "未配置引擎凭据：离线模式（显示本地镜像）"
            return
        }
        do {
            _ = try await sync.pullSessionList()
            reload()
            statusText = nil
        } catch {
            statusText = "引擎不可达：离线模式（显示本地镜像）"
        }
    }

    /// 后台刷新拉取腿（B-4）：全只读——会话列表 + 最近 N 个会话的 history 尾段
    ///（尾段覆盖镜像；N = BackgroundRefreshPlanner.maxSessionsPerRun）。无 UI，
    /// 失败静默计零；返回成功拉取的会话条数（列表腿计 1 条）。
    @discardableResult
    public func backgroundRefreshPull() async -> Int {
        guard let sync, credentialConfigured else { return 0 }
        var pulled = 0
        if (try? await sync.pullSessionList()) != nil {
            pulled += 1
        }
        reload()
        for sid in BackgroundRefreshPlanner.topSessionIds(sessions) {
            if (try? await sync.pullLatestHistory(sessionId: sid, limit: 50)) != nil {
                pulled += 1
            }
        }
        return pulled
    }

    /// 检查更新（B-5 M7）：读发布清单 artifacts.ios.app 槽位 → 状态行如实读数
    /// （本端不下载不安装——iOS 安装只能经 Mac 重签循环面）。NSLog B5UPDATE 作
    /// 真机矩阵证据行（只记结论与版本，不记 URL 全文）。
    public func checkForUpdates() async {
        guard let checker = updateChecker else {
            statusText = "检查更新：未配置清单地址"
            NSLog("B5UPDATE no-manifest-url")
            return
        }
        let outcome = await checker.check(currentVersion: appVersion)
        switch outcome {
        case let .upToDate(current, slot):
            statusText = "已是最新（本机 \(current) / 槽位 \(slot)）"
            NSLog("B5UPDATE upToDate current=\(current) slot=\(slot)")
        case let .available(offer):
            statusText = "发现新版本 \(offer.version)（\(offer.sizeBytes / 1024 / 1024)MB）— 经 Mac 重签循环安装"
            NSLog("B5UPDATE available slot=\(offer.version) sizeBytes=\(offer.sizeBytes)")
        case let .noIOSlot(current):
            statusText = "清单无 iOS 安装包槽位（IPA 尚未发布；本机 \(current)）"
            NSLog("B5UPDATE noIOSlot current=\(current)")
        case let .noDesktopSlot(current):
            // B-7 桌面槽 case：checkMac 才会产出（本函数走 ios 槽位路径，此分支
            // 不可达，仅枚举穷尽性要求）；桌面通道读数行归 DesktopApp 的 B7UPD。
            statusText = "清单无桌面安装包槽位（本机 \(current)）"
            NSLog("B5UPDATE noDesktopSlot current=\(current)")
        case let .unreachable(reason):
            statusText = "检查更新失败：\(reason)"
            NSLog("B5UPDATE unreachable")
        }
    }
}

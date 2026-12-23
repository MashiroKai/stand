// Stand 独立 App（纯原生路线 B）—— @main 壳。
// B-1：真引擎在线对接——引擎地址/凭据走环境变量装配（EngineConfig.fromEnvironment，
// 值不打日志不落盘）；无凭据 = 显式离线降级态。DEMO 种子已随 B-1 移除：
// 空镜像 + 未同步 = 「还没有会话」空态，首次在线刷新后出现真实会话。
// B-2：WS 发送通道 + 发件箱（发送先写本地，重连按序补发，幂等键兜底）。
// 无凭据 = 不建通道（发件箱条目留本地，纯离线形态）。
// B-3：媒体附件离线缓存（AttachmentCache + MediaAttachmentResolver）+ 流式 live
// 更新（LiveUpdateEngine 挂同一 WS 通道的事件流）+ E2E 种子脚手架（E2ESeed.swift，
// 环境变量驱动；缺席 = 零开销）。
// B-4 系统能力面：本地通知（askUser 卡到站，后台才打扰 + 幂等）、深链 stand://
// （session/compose）、后台刷新（BGAppRefreshTask 注册/提交/只读拉取）、分享收件箱
// drain（StandShareExtension 写入 → 前台预填撰写面）；推送面等证书（缺项登记）。

import SwiftUI
import StandKitCore
import StandKitUI

@main
struct StandKitAppApp: App {
    @State private var model: SessionListModel?
    /// B-4 通知路由（决策面在 Core NotificationRouter；scheduler iOS = UN 真面）。
    @State private var router: NotificationRouter?
    @Environment(\.scenePhase) private var scenePhase
    #if os(iOS)
    @State private var notificationDelegate = NotificationDelegate()
    #endif

    init() {
        #if os(iOS)
        // BGTask 注册要求 didFinishLaunching 前（App.init 即启动早期）。
        // 深链回调装配在 bootstrap（init 的 self 是 mutating 参数，escaping
        // 闭包不可捕获；bootstrap 为普通方法，捕获值拷贝 + @State 存储共享）。
        BackgroundRefresh.register()
        UNUserNotificationCenter.current().delegate = notificationDelegate
        #endif
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if let model {
                    SessionListView(model: model)
                } else {
                    ProgressView("正在打开本地库…")
                }
            }
            .tint(DS.accent)
            .task { await bootstrap() }
            .onOpenURL { url in handleDeepLink(url) }
            .onChange(of: scenePhase) { _, phase in
                // 前台态回写通知路由（后台才打扰规则）。
                router?.appIsActive = (phase == .active)
                if phase == .active {
                    drainSharedInbox()
                }
                if phase == .background {
                    #if os(iOS)
                    BackgroundRefresh.schedule()
                    #endif
                }
            }
        }
    }

    /// 深链路由（B-4）：stand://session/<id>[?ask=<rid>] 开详情（已开 = 切换目标）；
    /// stand://compose?text= 预填撰写（列表层 pendingComposerText，开详情生效）。
    private func handleDeepLink(_ url: URL) {
        guard let link = StandDeepLink.parse(url) else { return }
        switch link {
        case let .session(id, _):
            model?.openDeepLink(sessionId: id)
        case let .compose(text):
            model?.pendingComposerText = text
            model?.reload()
        }
    }

    /// 分享收件箱 drain（B-4）：前台时取扩展落箱条目 → 撰写预填（一次性消费）。
    private func drainSharedInbox() {
        let entries = SharedInbox().drain()
        guard let first = entries.first else { return }
        let text = entries.count > 1
            ? "[分享 ×\(entries.count)]\n\(first.text)"
            : first.text
        model?.pendingComposerText = text
    }

    private func bootstrap() async {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("StandKit", isDirectory: true)
        let url = base.appendingPathComponent("mirror.sqlite3")
        do {
            let store = try SQLiteStore(url: url)
            let mirror = try SessionMirror(store: store)
            let config = EngineConfig.fromEnvironment()
            let api = URLSessionEngineAPI(config: config)
            let sync = SessionSyncEngine(api: api, mirror: mirror)
            let env = ProcessInfo.processInfo.environment

            // B-3 媒体面：附件磁盘缓存（Caches/StandKitAttachments）+ 解析器
            // （有凭据才建网络腿；纯离线只吃磁盘缓存）。
            let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            let cache = AttachmentCache(directory: caches.appendingPathComponent("StandKitAttachments",
                                                                            isDirectory: true))
            let resolver: MediaAttachmentResolver? = config.hasCredential
                ? MediaAttachmentResolver(api: api, cache: cache) : nil

            // B-2/B-3：有凭据才建 WS 通道（发件箱补发 + live 推帧共用一条连接）；
            // live 引擎常建（无通道 = 纯状态机：E2E 种子注入/测试面可用，零网络开销）。
            var outbox: OutboxEngine?
            var live: LiveUpdateEngine?
            let liveEngine = LiveUpdateEngine(mirror: mirror)
            live = liveEngine
            if config.hasCredential {
                let channel = EngineWebSocketChannel(config: config)
                let engine = OutboxEngine(mirror: mirror, channel: channel)
                outbox = engine
                liveEngine.attach(channel)
                engine.start() // 首次连接 kick：握手开 → connected → 发件箱按序补发
            }

            let m = SessionListModel(mirror: mirror, sync: sync, credentialConfigured: config.hasCredential,
                                     outbox: outbox, live: live, attachmentResolver: resolver)
            if let outbox { m.attachOutbox(outbox) }
            if let live { m.attachLive(live) }

            // E2E 脚手架（B-1/B-2/B-3/B-4）：环境变量驱动的镜像种子与自动开详情。
            m.autoOpenDetailId = env["STANDKIT_E2E_OPEN_DETAIL"]
            if env["STANDKIT_E2E_RECALL"] == "1" {
                m.e2eAutoRecallDetail = true
            }
            if let sid = E2ESeed.renderSeedIfRequested(env, mirror: mirror), m.autoOpenDetailId == nil {
                m.autoOpenDetailId = sid
            }
            if let sid = E2ESeed.perfSeedIfRequested(env, mirror: mirror), m.autoOpenDetailId == nil {
                m.autoOpenDetailId = sid
                m.e2ePerfProbe = true
            }
            if let sid = E2ESeed.askSeedIfRequested(env, mirror: mirror), m.autoOpenDetailId == nil {
                m.autoOpenDetailId = sid
            }
            // E2E 脚手架（B-5 草稿留存腿）：种会话 + 写持久草稿（M4 重载恢复腿的落种面）。
            if let sid = E2ESeed.draftSeedIfRequested(env, mirror: mirror), m.autoOpenDetailId == nil {
                m.autoOpenDetailId = sid
            }
            // E2E 脚手架（B-4）：分享收件箱种子（simctl 无法起分享面板的绕行腿）。
            if env["STANDKIT_E2E_SHARED_INBOX"] == "1" {
                SharedInbox().add(name: "e2e-seed", text: "来自分享扩展的种子文本（B-4 演示腿）")
            }

            // B-4 通知路由：授权 + ask 事件流常驻消费（后台才打扰 + requestId 幂等）。
            let r = NotificationRouter(scheduler: UNLocalNotificationScheduler())
            router = r
            // 深链点按回链（通知横幅 → stand:// 路由；装配在 bootstrap：init 的
            // self 是 mutating 参数不可被 escaping 闭包捕获，此处为普通方法——
            // 捕获 self 值拷贝，@State 底层存储共享，写 model 生效）。
            #if os(iOS)
            notificationDelegate.onDeepLink = { url in
                Task { @MainActor in self.handleDeepLink(url) }
            }
            #endif
            let titleOf: @Sendable (String) -> String = { sid in
                (try? mirror.sessions())?.first { $0.id == sid }?.name ?? ""
            }

            // B-5 检查更新面：清单地址走环境变量（缺席 = nil → 状态行显式降级读数）。
            m.updateChecker = env["STANDKIT_UPDATE_MANIFEST_URL"].flatMap(URL.init(string:))
                .map { UpdateChecker(manifestURL: $0) }
            m.appVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0"

            m.reload()
            model = m
            // B-5 M1 冷启动读数行：本地镜像就绪到首帧（脚本侧量 spawn→本行毫秒；
            // 打在 refreshFromEngine 之前——读数 = 离线先渲染面，不依赖引擎在线）。
            NSLog("B5BOOT model-ready")
            #if os(iOS)
            AppRuntime.shared.listModel = m
            #endif
            // E2E 脚手架（B-4 内存腿）：三时点足迹采样（NSLog B4MEM + JSON 落 tmp）。
            if env["STANDKIT_E2E_MEM_PROBE"] == "1" {
                MemoryProbe.runProbe()
            }
            // 首启即在线刷新（无凭据/不可达时是显式降级态，镜像照常显示）。
            await m.refreshFromEngine()
            // E2E 脚手架（B-5 更新检查腿）：刷新后、通知授权前跑一次检查更新——
            // ①放刷新后 = 状态行不被 refreshFromEngine 的离线态文案覆盖（M7 截图
            // 留证面）；②放 r.bootstrap() 前 = 全新安装时通知授权弹框会挂住后续
            // await（simctl 点不了弹框），更新检查不依赖通知面，先跑先留证。
            if env["STANDKIT_E2E_UPDATE_CHECK"] == "1" {
                await m.checkForUpdates()
            }
            // E2E 脚手架（B-2）：自动入队一条（离线腿用死端口；在线腿连真引擎观察补发）。
            // 放通知授权（r.bootstrap()）之前，与更新检查腿同一排序理由：全新安装的
            // 授权弹框会挂住后续 await（simctl 点不了弹框；B-5 M6 复跑实证入队未执行）。
            // 发件箱腿不依赖通知面；outbox 在 init 已建好（有凭据时），flush 自带
            // connect 闸门（OutboxEngine.flushInner），未连上时入队留存待补发。
            if let sid = env["STANDKIT_E2E_OUTBOX_SESSION"],
               let text = env["STANDKIT_E2E_OUTBOX_TEXT"], let outbox {
                _ = try? outbox.enqueue(sessionId: sid, content: text)
                await outbox.flush()
                m.reload()
            }
            // 通知授权（系统首次弹框）+ ask 流消费启动（App 生命周期常驻）。
            await r.bootstrap()
            if let live {
                Task { await r.consume(live.askEvents, titleOf: titleOf) }
            }
            // E2E 脚手架（B-4 通知投递面）：绕过前台压制直接投递一条决策——
            // planner 决策面（后台才打扰/幂等）由单测钉；本腿演示 UN 投递真面横幅
            //（simctl 无法压后台等 live 帧，UN 系统面横幅前台即可弹）。
            if env["STANDKIT_E2E_NOTIFY_SEED"] == "1" {
                Task {
                    await r.bootstrap()
                    if let d = NotificationPlanner.decisionForAsk(
                        sessionId: "e2e-ask-seed", sessionTitle: "B-4 作答通道样例",
                        requestId: "e2e-notif-1", question: "演示：用哪个部署方案？",
                        appIsActive: false, alreadyNotified: []) {
                        await r.scheduler.present(d)
                    }
                }
            }
            // E2E 脚手架（B-3）：live 在飞种子（流式面截图腿；模拟器 WS 静默失败的绕行）。
            E2ESeed.liveSeedIfRequested(env, live: live)
        } catch {
            // 本地库打不开：保持加载态 + 控制台可见错误（真机首启不应走到）。
            NSLog("StandKit bootstrap failed: \(error)")
        }
    }
}

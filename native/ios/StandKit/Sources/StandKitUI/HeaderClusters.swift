// 头部右簇功能面（B-10 ②）：50 高浮条右侧五钮（搜索/后台任务/语音/定时/画布——
// index.html:876-910）的面板本体。真实/占位逐项（回执同步登记）：
//   · 搜索   = 真功能：本地镜像跨会话 LIKE 检索（SessionMirror.searchMessages）——
//     web chatSearch.js 数据面 = REST 全量历史客户端过滤，原生同语义在镜像收口
//     （离线可搜零网络）；点击命中 = 打开会话（跳转定位到窗内行，窗外行只开会话
//     ——诚实降级，回执登记）。
//   · 定时   = 真功能：引擎 WS listEventTasks → eventTaskList 真数据
//     （WsTasksWorkspaceHandlers.scala:677-695）；只读列表 + 运行计数徽标
//     （scheduled-task.js updateBadge 同口径）；新建/开关/删除操作未接（诚实横幅）。
//   · 后台任务 = 诚实占位：web 后台智能体帧面（bg-dropdown 合并面板）原生未建，
//     不造假数据——空态说明。
//   · 语音   = 诚实占位：web 语音输出走浏览器 TTS（/api/tts + transcribe WS），
//     原生语音引擎面未建——空态说明。
//   · 画布   = 诚实占位：web 右侧 doc/canvas 面板（canvas.js openCanvas）= B-8
//     仍差⑥未建——右侧玻璃卡壳 + 空态说明。
// 视觉口径：浮层 = B-9 usage/settings 居中玻璃卡同构；徽标 = CountBadge 共享件。

import SwiftUI
import StandKitCore

#if os(macOS)

// MARK: - 搜索（真功能：镜像数据面）

@Observable
final class SessionSearchModel {
    enum Phase: Equatable { case idle, searched }
    private(set) var phase: Phase = .idle
    private(set) var hits: [SessionMirror.SearchHit] = []
    private(set) var queried = ""
    /// 取数闭包（壳装配 = model.searchMessages；nil = 无镜像态）。
    var search: ((String) -> [SessionMirror.SearchHit])?

    func run(_ query: String) {
        queried = query
        guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            hits = []
            phase = .idle
            return
        }
        hits = search?(query) ?? []
        phase = .searched
        NSLog("B10SEARCH query=\(query.count)char hits=\(hits.count)")
    }
}

/// 搜索浮层（web chatSearch 检索窗范式近似：输入 + 命中列表；命中行 = 会话名 +
/// 正文预览 + 时间；点击 = 打开会话）。
struct SessionSearchOverlayView: View {
    @State var model = SessionSearchModel()
    let onOpenSession: (String) -> Void
    let onClose: () -> Void
    @State private var query = ""

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("搜索消息")
                    .font(DS.font(named: "title"))
                    .foregroundStyle(DS.frameTextBright)
                Spacer(minLength: 0)
                Button {
                    onClose()
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 16))
                        .foregroundStyle(DS.frameTextMuted)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭搜索")
            }
            .padding(DS.space(named: "s3"))

            HStack(spacing: DS.space(named: "s2")) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 13))
                    .foregroundStyle(DS.frameTextMuted)
                TextField("输入关键词，跨会话检索消息正文…", text: $query)
                    .textFieldStyle(.plain)
                    .font(DS.font(named: "body"))
                    .onSubmit { model.run(query) }
                    .accessibilityLabel("搜索关键词")
                if !query.isEmpty {
                    Button {
                        query = ""
                        model.run("")
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(DS.frameTextDim)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("清空关键词")
                }
            }
            .padding(.horizontal, DS.space(named: "s3"))
            .frame(height: 36)
            .background(RoundedRectangle(cornerRadius: DS.radius(named: "xl")).fill(DS.glassFill))
            .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "xl"))
                .strokeBorder(DS.glassBorder, lineWidth: 1))
            .padding(.horizontal, DS.space(named: "s3"))

            results
        }
        .frame(width: 560, height: 480)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: DS.radius(named: "shell"), style: .continuous))
        .background(DS.glassFill, in: RoundedRectangle(cornerRadius: DS.radius(named: "shell"), style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "shell"), style: .continuous)
            .strokeBorder(DS.glassBorder, lineWidth: 1))
        .shadow(color: .black.opacity(0.10), radius: 24, y: 8)
        .onExitCommand { onClose() } // Esc 三段式中的关闭段（检索窗同语义）
    }

    @ViewBuilder
    private var results: some View {
        switch model.phase {
        case .idle:
            RailEmptyState(text: "输入关键词后回车检索\n（本地镜像已有会话正文，离线可搜）")
        case .searched:
            if model.hits.isEmpty {
                RailEmptyState(text: "没有命中「\(model.queried)」的消息")
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(model.hits) { hit in
                            Button {
                                onOpenSession(hit.sessionId)
                            } label: {
                                VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                                    HStack {
                                        Text(hit.sessionName)
                                            .font(DS.font(named: "row"))
                                            .foregroundStyle(DS.frameTextBright)
                                            .lineLimit(1)
                                        Spacer(minLength: 0)
                                        Text(ConvTimeFormat.label(hit.timestampMs))
                                            .font(DS.font(named: "meta"))
                                            .foregroundStyle(DS.frameTextDim)
                                    }
                                    Text(hit.text)
                                        .font(DS.font(named: "hint"))
                                        .foregroundStyle(DS.frameTextMuted)
                                        .lineLimit(2)
                                }
                                .padding(.horizontal, DS.space(named: "s3"))
                                .padding(.vertical, DS.space(named: "s2"))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("命中：\(hit.sessionName)，\(hit.text.prefix(40))")
                        }
                    }
                    .padding(.vertical, DS.space(named: "s2"))
                }
            }
        }
    }
}

// MARK: - 定时（真功能：引擎 WS listEventTasks 真数据）

@Observable
final class HeaderTasksModel {
    enum Phase: Equatable { case idle, loading, loaded, err }
    private(set) var phase: Phase = .idle
    private(set) var tasks: [EventTaskDTO] = []
    private(set) var errorText: String?
    private var wsChannel: EngineSendChannel?
    private var liveEngine: LiveUpdateEngine?
    private var sessionId: String?
    private var pending: CheckedContinuation<[EventTaskDTO]?, Never>?

    var runningCount: Int { tasks.filter { $0.status == "running" }.count }

    func configure(wsChannel: EngineSendChannel?, liveEngine: LiveUpdateEngine?) {
        self.wsChannel = wsChannel
        self.liveEngine = liveEngine
        liveEngine?.setEventTaskListHandler { [weak self] tasks in
            Task { @MainActor in self?.handleReply(tasks) }
        }
    }

    /// 拉定时任务（fire-frame + 应答续期物 5s 超时；B9DATA 同律三态诚实打点）。
    func reload(sessionId: String?) async {
        self.sessionId = sessionId
        guard let channel = wsChannel else {
            phase = .err
            errorText = "未连接引擎通道（离线态）"
            NSLog("B10TASKS err=no-ws-channel")
            return
        }
        phase = .loading
        do {
            try await channel.sendEventFrame(SendFrameFactory.listEventTasks(sessionId: sessionId))
        } catch {
            phase = .err
            errorText = "请求发送失败：\(error)"
            NSLog("B10TASKS err=send-failed")
            return
        }
        let reply = await withCheckedContinuation { (c: CheckedContinuation<[EventTaskDTO]?, Never>) in
            pending = c
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                self.failPending("应答超时")
            }
        }
        if let tasks = reply {
            self.tasks = tasks
            phase = .loaded
            NSLog("B10TASKS rows=\(tasks.count) running=\(runningCount)")
        } else if phase == .loading {
            phase = .err
            errorText = "引擎未回 eventTaskList（超时）"
        }
    }

    private func handleReply(_ tasks: [EventTaskDTO]) {
        guard let c = pending else { return }
        pending = nil
        c.resume(returning: tasks)
    }

    private func failPending(_ message: String) {
        guard let c = pending else { return }
        pending = nil
        phase = .err
        errorText = message
        NSLog("B10TASKS err=timeout")
        c.resume(returning: nil)
    }
}

/// 定时任务浮层（web todoV2Panel 自动任务面近似：任务行 = 状态点 + 标题 +
/// 触发计划 + 最近结果；只读——操作面未接，诚实横幅）。
struct HeaderTasksOverlayView: View {
    @State var model: HeaderTasksModel
    let onClose: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("定时任务")
                    .font(DS.font(named: "title"))
                    .foregroundStyle(DS.frameTextBright)
                Spacer(minLength: 0)
                if model.phase == .loaded, model.runningCount > 0 {
                    CountBadge(count: model.runningCount)
                }
                Button {
                    onClose()
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 16))
                        .foregroundStyle(DS.frameTextMuted)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭定时任务")
            }
            .padding(DS.space(named: "s3"))
            HStack(spacing: DS.space(named: "s1")) {
                Image(systemName: "info.circle")
                    .font(.system(size: 11))
                    .foregroundStyle(DS.frameTextDim)
                Text("引擎真数据（只读）：新建 / 开关 / 删除操作未接")
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextDim)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, DS.space(named: "s3"))
            .padding(.bottom, DS.space(named: "s2"))
            list
        }
        .frame(width: 560, height: 480)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: DS.radius(named: "shell"), style: .continuous))
        .background(DS.glassFill, in: RoundedRectangle(cornerRadius: DS.radius(named: "shell"), style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "shell"), style: .continuous)
            .strokeBorder(DS.glassBorder, lineWidth: 1))
        .shadow(color: .black.opacity(0.10), radius: 24, y: 8)
        .onExitCommand { onClose() }
    }

    @ViewBuilder
    private var list: some View {
        switch model.phase {
        case .idle, .loading:
            RailEmptyState(text: "正在拉取定时任务…")
        case .err:
            RailEmptyState(text: "定时任务不可用", detail: model.errorText) {
                Task { await model.reload(sessionId: nil) }
            }
        case .loaded:
            if model.tasks.isEmpty {
                RailEmptyState(text: "暂无定时任务\n（引擎 eventTaskList 为空列表——真实空态）")
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: DS.space(named: "s1")) {
                        ForEach(model.tasks) { t in
                            taskRow(t)
                        }
                    }
                    .padding(.horizontal, DS.space(named: "s3"))
                    .padding(.vertical, DS.space(named: "s2"))
                }
            }
        }
    }

    private func taskRow(_ t: EventTaskDTO) -> some View {
        VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
            HStack(spacing: DS.space(named: "s2")) {
                Circle()
                    .fill(statusColor(t.status))
                    .frame(width: 7, height: 7)
                Text(t.title)
                    .font(DS.font(named: "row"))
                    .foregroundStyle(DS.frameTextBright)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Text(statusLabel(t.status))
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextDim)
            }
            HStack(spacing: DS.space(named: "s2")) {
                Text(kindLabel(t.kind))
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextMuted)
                if let next = t.nextTriggerAt, next > 0 {
                    Text("下次 \(ConvTimeFormat.label(next))")
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextMuted)
                }
                if let last = t.lastResultSummary, !last.isEmpty {
                    Text(last)
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextDim)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
        }
        .padding(DS.space(named: "s2"))
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DS.etchedBg, in: RoundedRectangle(cornerRadius: DS.radius(named: "input")))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("定时任务：\(t.title)，\(statusLabel(t.status))")
    }

    private func statusColor(_ s: String) -> Color {
        switch s {
        case "running": return DS.statusSuccess
        case "paused": return DS.statusWarn
        case "failed": return DS.statusError
        default: return DS.frameTextDim
        }
    }

    private func statusLabel(_ s: String) -> String {
        switch s {
        case "running": return "运行中"
        case "paused": return "已暂停"
        case "completed": return "已完成"
        case "failed": return "失败"
        default: return s
        }
    }

    private func kindLabel(_ k: String) -> String {
        switch k {
        case "scheduled": return "定时"
        case "conditional": return "条件"
        case "heartbeat": return "心跳"
        default: return k
        }
    }
}

// MARK: - 诚实占位浮层（后台任务 / 语音）

/// 占位说明浮层（不造假：按钮可点开空态/说明）。
struct HeaderPlaceholderOverlayView: View {
    let icon: String
    let title: String
    let detail: String
    let onClose: () -> Void

    var body: some View {
        VStack(spacing: DS.space(named: "s3")) {
            Image(systemName: icon)
                .font(.system(size: 28))
                .foregroundStyle(DS.frameTextDim)
            Text(title)
                .font(DS.font(named: "title"))
                .foregroundStyle(DS.frameTextBright)
            Text(detail)
                .font(DS.font(named: "hint"))
                .foregroundStyle(DS.frameTextMuted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                onClose()
            } label: {
                Text("知道了")
                    .font(DS.font(named: "btn"))
                    .foregroundStyle(DS.frameText)
                    .padding(.horizontal, DS.space(named: "s4"))
                    .padding(.vertical, DS.space(named: "s1"))
                    .background(Capsule().fill(DS.glassFill))
                    .overlay(Capsule().strokeBorder(DS.glassBorder, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .keyboardShortcut(.defaultAction)
        }
        .padding(DS.space(named: "s6"))
        .frame(width: 380)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: DS.radius(named: "shell"), style: .continuous))
        .background(DS.glassFill, in: RoundedRectangle(cornerRadius: DS.radius(named: "shell"), style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "shell"), style: .continuous)
            .strokeBorder(DS.glassBorder, lineWidth: 1))
        .shadow(color: .black.opacity(0.10), radius: 24, y: 8)
        .onExitCommand { onClose() }
    }
}

// MARK: - 画布占位（右侧停靠卡壳——web canvas-open 右栏同位）

/// 画布右栏占位（web 右侧 doc/canvas 面板 = B-8 仍差⑥未建；壳先落位 + 诚实空态）。
struct CanvasPlaceholderPanel: View {
    let onClose: () -> Void

    var body: some View {
        GlassCard {
            VStack(spacing: DS.space(named: "s3")) {
                HStack {
                    Text("画布")
                        .font(DS.font(named: "title"))
                        .foregroundStyle(DS.frameTextBright)
                    Spacer(minLength: 0)
                    Button {
                        onClose()
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 16))
                            .foregroundStyle(DS.frameTextMuted)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("关闭画布")
                }
                .padding(DS.space(named: "s3"))
                RailEmptyState(text: "画布面板本体未建",
                               detail: "web 右侧 doc/canvas 面板为既登记差距（仍差⑥）——\n本批只落壳位与诚实空态，不造假内容。")
            }
        }
        .frame(width: 320)
        .frame(maxHeight: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("画布面板（占位）")
    }
}

#endif

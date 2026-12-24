// 图标栏八面板本体（B-9 ①）：web 控制台侧栏换面（contacts/recordings/favorites/
// files）+ 主栏画布页（projects/plugins）+ 居中浮层（usage/settings）的原生复刻。
// 规格源 = src/main/resources/web/{index.html,css/*,js/*}（2026-12-24 逐项提取，
// file:line 引证见 vault 回执）：
//   · 侧栏面板框 = sidebar.css #sidebar-panel 208 / .panel-header 57-77（标题
//     fs-body·500 muted + 发丝底边）/ .panel 42-48（display:none → .active flex）；
//   · 联系人 = friends.css .fm-row/.fm-nf-entry/.fm-avatar-40 + contacts.js render
//     （搜索 → 新的朋友 → 设备 → 好友 (N) 行族；取数 GET /api/friends + /api/groups/invites）；
//   · 录音 = recordingPanel.css .recording-engine 引擎 pill + .recording-row 卡
//     （recordingSidebar.js paintList；取数 GET /api/recordings + /api/recording-engines；
//       角标 = completed 未阅计数，seen 集 = web nebflow_recording_seen_v1 同语义落 kv）；
//   · 收藏 = canvasFavorites.css .cfp-row（thumb 32 ext 徽 / 标题 / 短路径+日期；
//     取数 GET /api/canvas-favorites）；
//   · 文件 = explorer.js 树（深度 14 缩进 + chevron/icon/label；取数 WS listDir →
//     dirListing——sessionId 必带、path 相对会话根且不得越界，WsFileOpsHandlers.scala:74-128）；
//   · 项目 = projectPanel.css .project-card（标题头 + 五字段行 label 76 · 12/500；
//     取数 GET /api/projects）；
//   · 插件 = plugins.js .plugins-card（puzzle 图标 + 名 + 状态 pill + 可展开明细；
//     取数 GET /api/plugins）；
//   · 用量 = usage.css #usage-dashboard（min(92vw,720) 卡 / 合计卡栅 / 区段分段；
//     取数 GET /api/usage/aggregate?dim=day）——热力图/曲线未接，诚实占位；
//   · 设置 = settingsRows.css .set-card/.set-nav（行高 44 · icon 20 盒 · chevron）——
//     web 配置编辑经 WS getConfig，本批只读展示本机真实状态（诚实横幅）。
// 诚实面：面板内未接的能力（导入/录制/新建/配置编辑/热力图）一律禁用或占位，
// 不做假数据；空态文案取 web zh 面逐字（取不到的态写诚实文本）。

import SwiftUI
import UniformTypeIdentifiers
import StandKitCore

#if os(macOS)

// MARK: - 共享件：面板头 / 空态 / 计数徽标

/// 侧栏面板头（sidebar.css .panel-header 57-77：pad s3、标题 fs-body·500 muted
/// 上层同 B-8 会话面板头——13/500 + 0.5 字距 + 1px 发丝底边 + 右侧计数）。
struct RailPanelHeader: View {
    let title: String
    var count: Int? = nil

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(title)
                    .font(DS.font(named: "body").weight(.medium))
                    .foregroundStyle(DS.frameTextMuted)
                    .tracking(0.5)
                Spacer(minLength: 0)
                if let count, count > 0 {
                    Text("\(count)")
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
}

/// 面板空态/错误态（friends.css .fm-empty 206-212：pad s6·s3 居中 · fs-hint ·
/// lh 1.6；错误态附重试钮——contacts.js 失败面同形）。
struct RailEmptyState: View {
    let text: String
    var detail: String? = nil
    var onRetry: (() -> Void)? = nil

    var body: some View {
        VStack(spacing: DS.space(named: "s3")) {
            Text(text)
                .font(DS.font(named: "hint"))
                .foregroundStyle(DS.frameTextMuted)
                .multilineTextAlignment(.center)
            if let detail, !detail.isEmpty {
                Text(detail)
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextDim)
                    .multilineTextAlignment(.center)
            }
            if let onRetry {
                Button(action: onRetry) {
                    Label("重试", systemImage: "arrow.clockwise")
                        .font(DS.font(named: "hint"))
                        .foregroundStyle(DS.frameText)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, DS.space(named: "s3"))
        .padding(.vertical, DS.space(named: "s6"))
        .frame(maxWidth: .infinity)
    }
}

/// 计数角标（design-system.css:1894-1923 计数 pill 族：18px / badge-count-bg/fg /
/// fs-meta 11 · 700 · tabular；99+ 上限）。rail 徽标与会话行徽标共用口径。
struct CountBadge: View {
    let count: Int

    var body: some View {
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

// MARK: - 联系人面板（contacts.js render 477-623 / friends.css 行族）

@MainActor
@Observable
final class ContactsPanelModel {
    enum Phase: Equatable { case idle, loading, loaded, failed(String) }
    private(set) var phase: Phase = .idle
    private(set) var friends: [FriendSummaryDTO] = []
    private(set) var incoming: [FriendRequestDTO] = []
    private(set) var outgoing: [OutgoingRequestDTO] = []
    private(set) var invites: [GroupInviteDTO] = []
    var searchText = ""
    /// 好友请求/群邀请计数（rail 徽标；web updateBadge = 未阅入站请求）。
    var badgeCount: Int { incoming.count + invites.count }
    var hasCredential = true
    private var api: (any EngineAPI)?
    private(set) var loadedOnce = false

    func configure(api: (any EngineAPI)?, hasCredential: Bool) {
        self.api = api
        self.hasCredential = hasCredential
    }

    var filteredFriends: [FriendSummaryDTO] {
        guard !searchText.isEmpty else { return friends }
        return friends.filter { $0.label.localizedCaseInsensitiveContains(searchText) }
    }

    /// 取数（web doRefresh 同路径：GET /api/friends + /api/groups/invites——
    /// 邀请腿 best-effort 独立吞错，好友腿失败才进 failed）。
    func reload() async {
        guard let api, hasCredential else {
            phase = .idle
            NSLog("B9DATA contacts err=unconfigured") // 未装配即哑 = 面板缺陷，E2E 读真话
            return
        }
        phase = .loading
        do {
            let page = try await api.friends()
            friends = page.friends
            incoming = page.incoming
            outgoing = page.outgoing
        } catch {
            phase = .failed(Self.errorText(error))
            NSLog("B9DATA contacts err=\(Self.errorText(error))") // 失败也打点（闸门读真实错误）
            return
        }
        if let invitesPage = try? await api.groupInvites() {
            invites = invitesPage.incoming
        }
        phase = .loaded
        loadedOnce = true
        // E2E 读数行（只记面板名/行数/相，不记任何行内容）。
        NSLog("B9DATA contacts rows=\(friends.count) requests=\(incoming.count) invites=\(invites.count)")
    }

    static func errorText(_ error: Error) -> String {
        if case let EngineAPIError.httpStatus(code, _) = error { return "HTTP \(code)" }
        return String(describing: error)
    }
}

struct ContactsPanelView: View {
    let model: ContactsPanelModel

    var body: some View {
        VStack(spacing: 0) {
            RailPanelHeader(title: "联系人和设备", count: model.friends.isEmpty ? nil : model.friends.count)
            content
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("联系人面板")
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .idle:
            RailEmptyState(text: "未配置引擎凭据：登录后查看联系人")
        case .loading where model.friends.isEmpty:
            RailEmptyState(text: "读取中…")
        case .failed(let msg):
            RailEmptyState(text: "联系人读取失败", detail: msg) {
                Task { await model.reload() }
            }
        default:
            ScrollView {
                VStack(spacing: DS.space(named: "s1")) {
                    newFriendsEntry
                    if model.incoming.isEmpty && model.invites.isEmpty {
                        Text("暂无好友请求")
                            .font(DS.font(named: "meta"))
                            .foregroundStyle(DS.frameTextDim)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, DS.space(named: "inline"))
                    }
                    friendHeading
                    if model.friends.isEmpty {
                        Text("暂无联系人，搜索用户名或邮箱添加")
                            .font(DS.font(named: "hint"))
                            .foregroundStyle(DS.frameTextMuted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, DS.space(named: "inline"))
                    } else {
                        ForEach(model.filteredFriends) { f in
                            friendRow(f)
                        }
                    }
                }
                .padding(.top, DS.space(named: "s1"))
                .padding(.bottom, DS.space(named: "s3"))
            }
            .padding(.horizontal, DS.space(named: "s2"))
        }
    }

    /// 「新的朋友」入口行（friends.css .fm-nf-entry 574-609：36 圆 etched 图标盒 +
    /// fs-body·500 label + 计数徽标 + chevron）。
    private var newFriendsEntry: some View {
        HStack(spacing: DS.space(named: "s2")) {
            ZStack {
                RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
                    .fill(DS.etchedBg)
                Image(systemName: "person.badge.plus")
                    .font(.system(size: 15))
                    .foregroundStyle(DS.injected)
            }
            .frame(width: 36, height: 36)
            Text("新的朋友")
                .font(DS.font(named: "body").weight(.medium))
                .foregroundStyle(DS.frameText)
            Spacer(minLength: 0)
            if model.badgeCount > 0 {
                CountBadge(count: model.badgeCount)
            }
            Image(systemName: "chevron.right")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(DS.frameTextDim)
        }
        .padding(.horizontal, DS.space(named: "s2"))
        .padding(.vertical, DS.space(named: "s2"))
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
            .fill(DS.rowHoverGlass.opacity(0.01)))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("新的朋友，\(model.badgeCount) 条待处理")
    }

    private var friendHeading: some View {
        Text("好友 (\(model.friends.count))")
            .font(DS.font(named: "hint"))
            .foregroundStyle(DS.frameTextDim)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DS.space(named: "s2"))
            .padding(.top, DS.space(named: "s2"))
    }

    /// 好友行（friends.css .fm-row 44-64 + .fm-avatar-40 + .fm-row-name 13·500 +
    /// .fm-row-sub 11 muted；行态（选中/hover）本批不接（无点击面），只呈静态行）。
    private func friendRow(_ f: FriendSummaryDTO) -> some View {
        HStack(spacing: DS.space(named: "s2")) {
            ZStack {
                Circle().fill(DS.avatarBg)
                Circle().strokeBorder(DS.avatarBorder, lineWidth: 1)
                Text(String(f.label.first ?? "#"))
                    .font(DS.font(named: "title").weight(.medium))
                    .foregroundStyle(DS.avatarFg)
            }
            .frame(width: 40, height: 40)
            VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                Text(f.label)
                    .font(DS.font(named: "row"))
                    .foregroundStyle(f.blocked ? DS.frameTextMuted.opacity(0.55) : DS.text)
                    .lineLimit(3)
                if let bio = f.bio, !bio.isEmpty {
                    Text(bio)
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextMuted)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            if f.blocked {
                Text("已拉黑")
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextDim)
            }
        }
        .padding(.horizontal, DS.space(named: "s2"))
        .padding(.vertical, DS.space(named: "s2"))
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
            .fill(Color.clear))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("好友：\(f.label)")
    }
}

// MARK: - 录音面板（recordingSidebar.js mount 1148-1210 / recordingPanel.css）

@MainActor
@Observable
final class RecordingsPanelModel {
    enum Phase: Equatable { case idle, loading, loaded, failed(String) }
    private(set) var phase: Phase = .idle
    private(set) var recordings: [RecordingRowDTO] = []
    private(set) var defaultEngineName: String?
    var searchText = ""
    var hasCredential = true
    /// 已阅集合（web nebflow_recording_seen_v1 同语义；本端落 sync_state kv）。
    private var seenIds: Set<String> = []
    private var api: (any EngineAPI)?
    private var kvGet: ((String) -> String?)?
    private var kvSet: ((String, String) -> Void)?

    func configure(api: (any EngineAPI)?, hasCredential: Bool,
                   kvGet: @escaping (String) -> String?, kvSet: @escaping (String, String) -> Void) {
        self.api = api
        self.hasCredential = hasCredential
        self.kvGet = kvGet
        self.kvSet = kvSet
        if let raw = kvGet("recording_seen_ids"), !raw.isEmpty {
            seenIds = Set(raw.split(separator: ",").map(String.init))
        }
    }

    /// rail 徽标 = completed 且未阅（recordingSidebar.js paintBadge 同语义）。
    var badgeCount: Int {
        recordings.filter { $0.status == "completed" && !seenIds.contains($0.id) }.count
    }

    var filtered: [RecordingRowDTO] {
        guard !searchText.isEmpty else { return recordings }
        return recordings.filter { ($0.title ?? "").localizedCaseInsensitiveContains(searchText) }
    }

    /// 面板激活 = 阅读当刻 completed 列表（seen 落 kv 持久化；web 打开录音阅同源）。
    func panelShown() {
        let done = recordings.filter { $0.status == "completed" }.map(\.id)
        guard !done.isEmpty else { return }
        seenIds.formUnion(done)
        kvSet?("recording_seen_ids", seenIds.sorted().joined(separator: ","))
    }

    func reload() async {
        guard let api, hasCredential else {
            phase = .idle
            NSLog("B9DATA recordings err=unconfigured")
            return
        }
        phase = .loading
        do {
            let page = try await api.recordings()
            recordings = page.recordings
        } catch {
            phase = .failed(ContactsPanelModel.errorText(error))
            NSLog("B9DATA recordings err=\(ContactsPanelModel.errorText(error))")
            return
        }
        if let engines = try? await api.recordingEngines() {
            defaultEngineName = engines.engines.first { $0.id == engines.defaultEngineId }?.name
                ?? engines.engines.first?.name
        }
        phase = .loaded
        NSLog("B9DATA recordings rows=\(recordings.count) engine=\(defaultEngineName ?? "none")")
    }

    // MARK: B-11 ①b 导入/直录/行操作（web recordingSidebar.js 同款数据腿；
    //   上传 = POST /api/uploads/single 裸体 → resourceKey → POST /api/recordings/import；
    //   直录 = POST /captures → PUT chunks → POST finalize；行操作 = delete/retry。
    //   诚实面：属主面 403 / 引擎未配 503 / 麦克风不可用一律原样上屏 + B11REC 打点）。

    enum ActionPhase: Equatable { case idle, importing, recording, finalizing }

    private(set) var actionPhase: ActionPhase = .idle
    /// 动作结果横幅（成功/失败文案；空 = 无）。失败时 actionIsError=true。
    private(set) var actionMessage: String?
    private(set) var actionIsError = false
    /// 直录分块计数（UI「录制中 · N 块」）。
    private(set) var chunksSent = 0
    /// E2E 脚手架（B-11）：STANDKIT_E2E_REC_IMPORT=<abs path> 绕过文件选择器走真腿。
    var e2eImportPath: String?
    /// E2E 脚手架（B-11）：STANDKIT_E2E_REC_CAPTURE=1 自动起直录腿（真 POST /captures；
    /// 属主面 403 = 诚实错误态上屏 + B11REC 打点——E2E 闸读真话）。
    var e2eCaptureStart = false
    /// E2E 脚手架（B-12）：直录分块秒数（STANDKIT_E2E_REC_CHUNK_SECS，0.5…5 夹取；
    /// 调小 = 同样时长出多块，长录音多 chunk E2E 面）。
    var e2eChunkSeconds: Double = 5
    /// E2E 脚手架（B-12）：自动收音毫秒（STANDKIT_E2E_REC_CAPTURE_MS，0 = 手动；
    /// 起腿后延时 stopRecording → finalize，多 chunk + finalize 全链可观测）。
    var e2eCaptureMs: Int64 = 0
    private var e2eImportApplied = false
    private var e2eCaptureApplied = false

    private var recorder: MicCaptureRecorder?
    private var captureId: String?
    private var recorderTasks: [Task<Void, Never>] = []

    /// 扩展名 → 上传 MIME（web pickAndImport accept=audio/*,+mp4/mov 同域；缺省 octet-stream）。
    static func mimeForExtension(_ ext: String) -> String {
        switch ext.lowercased() {
        case "wav": return "audio/wav"
        case "mp3": return "audio/mpeg"
        case "m4a", "mp4": return "audio/mp4"
        case "mov": return "video/quicktime"
        case "ogg", "oga": return "audio/ogg"
        case "flac": return "audio/flac"
        case "aac": return "audio/aac"
        default: return "application/octet-stream"
        }
    }

    /// 导入腿（真数据）：读文件 → 上传 → import → 刷新列表。
    func importAudioFile(at url: URL) async {
        guard let api, hasCredential else {
            actionMessage = "未配置引擎凭据：登录后可导入录音"
            actionIsError = true
            NSLog("B11REC import=err=unconfigured")
            return
        }
        guard actionPhase == .idle else { return }
        actionPhase = .importing
        actionMessage = nil
        defer { actionPhase = .idle }
        do {
            let data = try Data(contentsOf: url)
            let name = url.lastPathComponent
            let mime = Self.mimeForExtension(url.pathExtension)
            let up = try await api.uploadRecordingAudio(name: name, mime: mime, data: data)
            guard let key = up.resourceKey, !key.isEmpty else {
                actionMessage = "上传应答缺 resourceKey"
                actionIsError = true
                NSLog("B11REC import=err=missing-resource-key")
                return
            }
            let stem = url.deletingPathExtension().lastPathComponent
            let resp = try await api.importRecording(
                path: key, title: stem, projectId: nil, sourceUrl: nil,
                engineId: nil, hotwords: nil)
            actionMessage = "已导入：\(resp.recording?.title ?? stem)（转写已排队）"
            actionIsError = false
            NSLog("B11REC import=ok")
            await reload()
        } catch {
            actionMessage = "导入失败：\(Self.actionErrorText(error))"
            actionIsError = true
            NSLog("B11REC import=err=\(Self.actionErrorText(error))")
        }
    }

    /// 直录起腿：POST /captures 建草稿 → 麦克风起采集（授权拒绝/引擎失败 = 诚实错误态）。
    func startRecording() async {
        guard let api, hasCredential else {
            actionMessage = "未配置引擎凭据：登录后可录制"
            actionIsError = true
            NSLog("B11REC capture=err=unconfigured")
            return
        }
        guard actionPhase == .idle else { return }
        do {
            let cap = try await api.createCapture(sampleRate: 16_000, channels: 1, mimeType: "audio/pcm")
            guard let cid = cap.captureId, !cid.isEmpty else {
                actionMessage = "草稿创建应答缺 captureId"
                actionIsError = true
                NSLog("B11REC capture=err=missing-capture-id")
                return
            }
            captureId = cid
        } catch {
            actionMessage = "录制失败：\(Self.actionErrorText(error))"
            actionIsError = true
            NSLog("B11REC capture=err=\(Self.actionErrorText(error))")
            return
        }
        chunksSent = 0
        actionPhase = .recording
        actionMessage = nil
        // B-12 ③ 多 chunk E2E 面：分块秒数可注入（生产缺省 5s 不变）。
        let rec = MicCaptureRecorder(targetSampleRate: 16_000, chunkSeconds: e2eChunkSeconds)
        recorder = rec
        rec.onEvent = { [weak self] event in
            Task { @MainActor in self?.handleRecorderEvent(event, api: api) }
        }
        await rec.start()
    }

    /// 停止录制：残块补发 → finalize（拼 WAV 建录音入转写）。
    func stopRecording() async {
        guard actionPhase == .recording, let rec = recorder else { return }
        actionPhase = .finalizing
        await rec.stop()
    }

    /// 丢弃草稿（取消直录）。
    func cancelRecording() async {
        guard let rec = recorder else { return }
        await rec.discard()
        recorder = nil
        let cid = captureId
        captureId = nil
        actionPhase = .idle
        if let api, let cid {
            try? await api.discardCapture(captureId: cid)
        }
        actionMessage = "已取消录制，草稿已丢弃"
        actionIsError = false
        NSLog("B11REC capture=discarded")
    }

    @MainActor
    private func handleRecorderEvent(_ event: MicCaptureEvent, api: any EngineAPI) {
        switch event {
        case .started:
            actionMessage = "录制中…"
            actionIsError = false
        case .chunk(let chunk):
            guard let cid = captureId else { return }
            chunksSent += 1
            Task {
                do {
                    _ = try await api.putCaptureChunk(captureId: cid, seq: chunk.seq, data: chunk.pcm16)
                    NSLog("B11REC capture=chunk seq=\(chunk.seq) bytes=\(chunk.pcm16.count)")
                } catch {
                    actionMessage = "分块上传失败：\(Self.actionErrorText(error))"
                    actionIsError = true
                    NSLog("B11REC capture=chunk-err=\(Self.actionErrorText(error))")
                }
            }
        case .stopped(let total, _):
            recorder = nil
            Task { await finalizeCapture(totalChunks: total, api: api) }
        case .failed(let reason):
            recorder = nil
            captureId = nil
            actionPhase = .idle
            actionMessage = "麦克风不可用：\(reason)"
            actionIsError = true
            NSLog("B11REC mic=unavailable reason=\(reason)")
        }
    }

    private func finalizeCapture(totalChunks: Int, api: any EngineAPI) async {
        guard let cid = captureId else {
            actionPhase = .idle
            return
        }
        captureId = nil
        do {
            let resp = try await api.finalizeCapture(captureId: cid, title: nil)
            actionMessage = "已收音（\(totalChunks) 块）：\(resp.recording?.title ?? "直录录音")（转写已排队）"
            actionIsError = false
            NSLog("B11REC finalize=ok chunks=\(totalChunks)")
            await reload()
        } catch {
            actionMessage = "收音失败：\(Self.actionErrorText(error))"
            actionIsError = true
            NSLog("B11REC finalize=err=\(Self.actionErrorText(error))")
        }
        actionPhase = .idle
    }

    /// 删除录音（DELETE /api/recordings/{id}；确认框在视图层）。
    func deleteRow(_ id: String) async {
        guard let api else { return }
        do {
            try await api.deleteRecording(id: id)
            actionMessage = "已删除"
            actionIsError = false
            NSLog("B11REC delete=ok")
            await reload()
        } catch {
            actionMessage = "删除失败：\(Self.actionErrorText(error))"
            actionIsError = true
            NSLog("B11REC delete=err=\(Self.actionErrorText(error))")
        }
    }

    /// 失败重试转写（POST /api/recordings/{id}/retry）。
    func retryRow(_ id: String) async {
        guard let api else { return }
        do {
            _ = try await api.retryRecording(id: id, engineId: nil)
            actionMessage = "已重新排队转写"
            actionIsError = false
            NSLog("B11REC retry=ok")
            await reload()
        } catch {
            actionMessage = "重试失败：\(Self.actionErrorText(error))"
            actionIsError = true
            NSLog("B11REC retry=err=\(Self.actionErrorText(error))")
        }
    }

    /// E2E 脚手架：注入路径导入（一次性；面板装配后由壳触发）。
    func applyE2EImportIfNeeded() async {
        guard let path = e2eImportPath, !path.isEmpty, !e2eImportApplied else { return }
        e2eImportApplied = true
        await importAudioFile(at: URL(fileURLWithPath: path))
    }

    /// E2E 脚手架：自动起直录腿（一次性；导入腿之后触发，互不并发）。
    /// B-12 ③ 多 chunk 面：e2eCaptureMs > 0 时起腿后延时自动收音——finalize 全链
    /// （残块补发 → POST finalize）随腿可观测，不再依赖外部 kill。
    func applyE2ECaptureIfNeeded() async {
        guard e2eCaptureStart, !e2eCaptureApplied else { return }
        e2eCaptureApplied = true
        NSLog("B11REC capture=armed chunkSecs=\(e2eChunkSeconds) autoStopMs=\(e2eCaptureMs)")
        await startRecording()
        if e2eCaptureMs > 0 {
            try? await Task.sleep(nanoseconds: UInt64(e2eCaptureMs) * 1_000_000)
            await stopRecording()
        }
    }

    /// E2E 分块秒数解析（0.5…5 夹取；非法 = 缺省 5——生产语义不变）。
    static func parseChunkSeconds(_ raw: String?) -> Double {
        guard let raw, !raw.isEmpty, let v = Double(raw), v.isFinite else { return 5 }
        return min(5, max(0.5, v))
    }

    /// E2E 自动收音毫秒解析（0…60_000 夹取；非法 = 0 手动）。
    static func parseCaptureMs(_ raw: String?) -> Int64 {
        guard let raw, !raw.isEmpty, let v = Int64(raw) else { return 0 }
        return min(60_000, max(0, v))
    }

    /// 动作错误文案：HTTP 状态 + 引擎错误码（body {code,error}）——属主面 403
    /// 显示「HTTP 403 AUTH_REQUIRED」级别的真实差异，不吞成一句「失败」。
    static func actionErrorText(_ error: Error) -> String {
        if case let EngineAPIError.httpStatus(code, body) = error {
            var text = "HTTP \(code)"
            if let data = body,
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let code = obj["code"] as? String, !code.isEmpty {
                text += " \(code)"
            }
            return text
        }
        return ContactsPanelModel.errorText(error)
    }
}

struct RecordingsPanelView: View {
    // @Bindable：searchText 绑定面（@Observable 类的 $ 绑定需 Bindable 包装）。
    @Bindable var model: RecordingsPanelModel
    /// 导入文件选择器（web pickAndImport 同域：audio/* + mp4/mov）。
    @State private var showImporter = false

    var body: some View {
        VStack(spacing: 0) {
            RailPanelHeader(title: "录音")
            actionsRow
            if let msg = model.actionMessage {
                actionBanner(msg)
            }
            content
        }
        .fileImporter(
            isPresented: $showImporter,
            allowedContentTypes: [.audio, .movie],
            allowsMultipleSelection: false) { result in
            guard case let .success(urls) = result, let url = urls.first else { return }
            let scoped = url.startAccessingSecurityScopedResource()
            Task {
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                await model.importAudioFile(at: url)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("录音面板")
    }

    /// 动作工具行（web recordingSidebar.js:1318-1323 录制 #recording-record-btn +
    /// 导入 #recording-import-btn 两主钮同位；右簇 = 行数）。
    private var actionsRow: some View {
        HStack(spacing: DS.space(named: "s2")) {
            Button {
                Task {
                    if model.actionPhase == .recording {
                        await model.stopRecording()
                    } else {
                        await model.startRecording()
                    }
                }
            } label: {
                Label(
                    model.actionPhase == .recording
                        ? "停止 (\(model.chunksSent) 块)"
                        : (model.actionPhase == .finalizing ? "收音中…" : "录制"),
                    systemImage: model.actionPhase == .recording ? "stop.circle.fill" : "mic.circle.fill")
                    .font(DS.font(named: "btn"))
                    .foregroundStyle(model.actionPhase == .recording ? DS.statusError : DS.frameText)
            }
            .buttonStyle(.plain)
            .disabled(model.actionPhase == .importing || model.actionPhase == .finalizing)
            .accessibilityLabel(model.actionPhase == .recording ? "停止录制" : "开始录制")

            Button {
                showImporter = true
            } label: {
                Label("导入", systemImage: "square.and.arrow.down")
                    .font(DS.font(named: "btn"))
                    .foregroundStyle(DS.frameText)
            }
            .buttonStyle(.plain)
            .disabled(model.actionPhase != .idle)
            .accessibilityLabel("导入录音文件")

            if model.actionPhase == .recording {
                Button {
                    Task { await model.cancelRecording() }
                } label: {
                    Text("丢弃")
                        .font(DS.font(named: "btn"))
                        .foregroundStyle(DS.frameTextMuted)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("丢弃当前录制")
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, DS.space(named: "s2"))
        .padding(.vertical, DS.space(named: "s1"))
    }

    /// 动作结果横幅（诚实态：成功/失败同位展示；错误附引擎码）。
    private func actionBanner(_ msg: String) -> some View {
        Text(msg)
            .font(DS.font(named: "meta"))
            .foregroundStyle(model.actionIsError ? DS.statusError : DS.statusSuccess)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DS.space(named: "s2"))
            .padding(.vertical, DS.space(named: "half"))
            .accessibilityLabel(model.actionIsError ? "录音动作失败：\(msg)" : "录音动作完成：\(msg)")
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .idle:
            RailEmptyState(text: "未配置引擎凭据：登录后查看录音")
        case .loading where model.recordings.isEmpty:
            RailEmptyState(text: "读取中…")
        case .failed(let msg):
            RailEmptyState(text: "录音读取失败", detail: msg) {
                Task { await model.reload() }
            }
        default:
            ScrollView {
                VStack(spacing: DS.space(named: "s2")) {
                    enginePill
                    searchRow
                    if model.recordings.isEmpty {
                        RailEmptyState(text: "还没有录音：点「导入」放一段音频进来。")
                    } else if model.filtered.isEmpty {
                        RailEmptyState(text: "没有匹配的录音")
                    } else {
                        ForEach(model.filtered) { r in
                            recordingRow(r)
                                .contextMenu {
                                    Button("重试转写") { Task { await model.retryRow(r.id) } }
                                    Button("删除录音", role: .destructive) {
                                        Task { await model.deleteRow(r.id) }
                                    }
                                }
                        }
                    }
                }
                .padding(.horizontal, DS.space(named: "s2"))
                .padding(.top, DS.space(named: "s2"))
                .padding(.bottom, DS.space(named: "s3"))
            }
        }
    }

    /// 引擎 pill（recordingPanel.css .recording-engine 1032-1060：etched 底全圆角
    /// pill + 状态点（on=绿/off=红）+ fs-hint；无引擎 = 引导 pill「配置转写引擎」）。
    private var enginePill: some View {
        HStack(spacing: DS.space(named: "s1")) {
            Circle()
                .fill(model.defaultEngineName != nil ? DS.statusSuccess : DS.statusError)
                .frame(width: 4, height: 4)
            Text(model.defaultEngineName ?? "配置转写引擎")
                .font(DS.font(named: "hint"))
                .foregroundStyle(DS.frameText)
                .lineLimit(1)
        }
        .padding(.horizontal, DS.space(named: "s2"))
        .frame(minHeight: 24)
        .background(DS.etchedBg, in: Capsule())
        .overlay(Capsule().strokeBorder(DS.glassBorder, lineWidth: 1))
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityLabel("转写引擎：\(model.defaultEngineName ?? "未配置")")
    }

    private var searchRow: some View {
        HStack(spacing: DS.space(named: "s2")) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12))
                .foregroundStyle(DS.frameTextMuted)
            TextField("搜索录音", text: $model.searchText)
                .textFieldStyle(.plain)
                .font(DS.font(named: "hint"))
                .foregroundStyle(DS.frameText)
        }
        .padding(.horizontal, DS.space(named: "s2"))
        .frame(height: 30)
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
            .fill(DS.glassFill))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
            .strokeBorder(DS.glassBorder, lineWidth: 1))
    }

    /// 录音卡（recordingPanel.css .recording-row/.recording-item 35-76：surface 底
    /// radius xl · 标题 fs-body·500 · meta/status fs-hint muted · 4px 进度条 ·
    /// 32 缩略盒（ext 徽））。
    private func recordingRow(_ r: RecordingRowDTO) -> some View {
        VStack(alignment: .leading, spacing: DS.space(named: "half")) {
            HStack(spacing: DS.space(named: "s2")) {
                VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                    Text(r.title ?? "(未命名录音)")
                        .font(DS.font(named: "body").weight(.medium))
                        .foregroundStyle(DS.frameText)
                        .lineLimit(1)
                    HStack(spacing: DS.space(named: "s2")) {
                        Text(Self.statusText(r.status))
                            .font(DS.font(named: "hint"))
                            .foregroundStyle(DS.frameTextMuted)
                        if let dur = r.durationS, dur > 0 {
                            Text(Self.durationText(dur))
                                .font(DS.font(named: "meta"))
                                .foregroundStyle(DS.frameTextDim)
                                .monospacedDigit()
                        }
                        Spacer(minLength: 0)
                    }
                }
                Spacer(minLength: 0)
                thumbBox(r)
            }
            if r.status == "running" || r.status == "submitting" {
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(DS.etchedBg)
                        Capsule()
                            .fill(DS.injected)
                            .frame(width: geo.size.width * CGFloat(min(max(r.progress ?? 0, 0), 1)))
                    }
                }
                .frame(height: 4)
            }
            if let err = r.error?.message, !err.isEmpty {
                Text(err)
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.statusError)
                    .lineLimit(2)
            }
        }
        .padding(DS.space(named: "s2"))
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
            .fill(DS.surface.opacity(0.72)))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
            .strokeBorder(DS.glassBorder, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("录音：\(r.title ?? r.id)，\(Self.statusText(r.status))")
    }

    /// 32 缩略盒（.recording-item-thumb 1113-1132：32 盒 radius input · sunken 底；
    /// 本批无音频预览面 → ext 字徽诚实档）。
    private func thumbBox(_ r: RecordingRowDTO) -> some View {
        ZStack {
            RoundedRectangle(cornerRadius: DS.radius(named: "input"), style: .continuous)
                .fill(DS.bg)
            Text("REC")
                .font(DS.font(named: "meta"))
                .foregroundStyle(DS.frameTextDim)
        }
        .frame(width: 32, height: 32)
    }

    /// 状态文案（wire 六值直译；web 录音面板状态行的中文面）。
    static func statusText(_ status: String?) -> String {
        switch status {
        case "queued": return "排队中"
        case "submitting": return "提交中"
        case "running": return "转写中"
        case "completed": return "已完成"
        case "failed": return "失败"
        case "cancelled": return "已取消"
        default: return status ?? "未知"
        }
    }

    static func durationText(_ seconds: Double) -> String {
        let s = Int(seconds.rounded())
        return String(format: "%d:%02d", s / 60, s % 60)
    }
}

// MARK: - 收藏面板（canvasFavoritesPage.js buildPage 163-410 / canvasFavorites.css）

@MainActor
@Observable
final class FavoritesPanelModel {
    enum Phase: Equatable { case idle, loading, loaded, failed(String) }
    private(set) var phase: Phase = .idle
    private(set) var entries: [FavoriteEntryDTO] = []
    var searchText = ""
    var hasCredential = true
    private var api: (any EngineAPI)?

    func configure(api: (any EngineAPI)?, hasCredential: Bool) {
        self.api = api
        self.hasCredential = hasCredential
    }

    var filtered: [FavoriteEntryDTO] {
        guard !searchText.isEmpty else { return entries }
        return entries.filter {
            ($0.title ?? "").localizedCaseInsensitiveContains(searchText)
                || $0.path.localizedCaseInsensitiveContains(searchText)
        }
    }

    func reload() async {
        guard let api, hasCredential else {
            phase = .idle
            NSLog("B9DATA favorites err=unconfigured")
            return
        }
        phase = .loading
        do {
            let page = try await api.canvasFavorites()
            entries = page.list
        } catch {
            phase = .failed(ContactsPanelModel.errorText(error))
            NSLog("B9DATA favorites err=\(ContactsPanelModel.errorText(error))")
            return
        }
        phase = .loaded
        NSLog("B9DATA favorites rows=\(entries.count)")
    }
}

struct FavoritesPanelView: View {
    // @Bindable：searchText 绑定面（@Observable 类的 $ 绑定需 Bindable 包装）。
    @Bindable var model: FavoritesPanelModel

    var body: some View {
        VStack(spacing: 0) {
            RailPanelHeader(title: "收藏")
            content
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("收藏面板")
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .idle:
            RailEmptyState(text: "未配置引擎凭据：登录后查看收藏")
        case .loading where model.entries.isEmpty:
            RailEmptyState(text: "读取中…")
        case .failed(let msg):
            RailEmptyState(text: "收藏读取失败", detail: msg) {
                Task { await model.reload() }
            }
        default:
            ScrollView {
                VStack(spacing: DS.space(named: "s2")) {
                    searchRow
                    if model.entries.isEmpty {
                        RailEmptyState(text: "还没有收藏。在文档顶部点星标即可收藏。")
                    } else if model.filtered.isEmpty {
                        RailEmptyState(text: "没有匹配的收藏")
                    } else {
                        ForEach(model.filtered) { e in
                            favoriteRow(e)
                        }
                    }
                }
                .padding(.horizontal, DS.space(named: "s2"))
                .padding(.top, DS.space(named: "s2"))
                .padding(.bottom, DS.space(named: "s3"))
            }
        }
    }

    private var searchRow: some View {
        HStack(spacing: DS.space(named: "s2")) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12))
                .foregroundStyle(DS.frameTextMuted)
            TextField("搜索收藏", text: $model.searchText)
                .textFieldStyle(.plain)
                .font(DS.font(named: "hint"))
                .foregroundStyle(DS.frameText)
        }
        .padding(.horizontal, DS.space(named: "s2"))
        .frame(height: 30)
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
            .fill(DS.glassFill))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
            .strokeBorder(DS.glassBorder, lineWidth: 1))
    }

    /// 收藏行（canvasFavorites.css .cfp-row 313-368：surface 底 radius button ·
    /// thumb 32 盒（ext 字徽/PDF 徽）· 标题 fs-title·600 · 短路径 + 日期 meta）。
    private func favoriteRow(_ e: FavoriteEntryDTO) -> some View {
        HStack(spacing: DS.space(named: "s2")) {
            thumbBox(e)
            VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                Text(e.title ?? e.path)
                    .font(DS.font(named: "body").weight(.semibold))
                    .foregroundStyle(DS.frameText)
                    .lineLimit(1)
                Text(Self.metaText(e))
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextMuted)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(DS.space(named: "s2"))
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
            .fill(DS.surface.opacity(0.72)))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
            .strokeBorder(DS.glassBorder, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("收藏：\(e.title ?? e.path)")
    }

    /// thumb 盒（.cfp-thumb 361-368：32 盒 etched 底；图缩略需 nf-obj 拉取——本批
    /// ext 字徽 / PDF 徽诚实档，图片缩略列后批）。
    private func thumbBox(_ e: FavoriteEntryDTO) -> some View {
        let ext = Self.extLabel(e.path)
        return ZStack {
            RoundedRectangle(cornerRadius: DS.radius(named: "input"), style: .continuous)
                .fill(DS.etchedBg)
            Text(ext)
                .font(.system(size: 9, weight: .semibold, design: .monospaced))
                .foregroundStyle(DS.frameTextMuted)
        }
        .frame(width: 32, height: 32)
    }

    static func extLabel(_ path: String) -> String {
        let base = (path as NSString).lastPathComponent
        if base.lowercased().hasSuffix(".pdf") { return "PDF" }
        guard let dot = base.lastIndex(of: "."), base.index(after: dot) < base.endIndex else {
            return "DOC"
        }
        return String(String(base[base.index(after: dot)...]).uppercased().prefix(4))
    }

    /// meta 行：短路径 + 日期（.cfp-row-src 两行省略短路径 + .cfp-row-date）。
    static func metaText(_ e: FavoriteEntryDTO) -> String {
        let dir = (e.path as NSString).deletingLastPathComponent
        let short = dir.split(separator: "/").suffix(1).first.map(String.init) ?? dir
        var parts = [short]
        if let saved = e.savedAt, saved > 0 {
            let d = Date(timeIntervalSince1970: TimeInterval(saved) / 1000)
            let f = DateFormatter()
            f.dateFormat = "M月d日"
            parts.append(f.string(from: d))
        }
        return parts.joined(separator: " · ")
    }
}

// MARK: - 文件面板（explorer.js 树 / WsFileOpsHandlers.scala listDir→dirListing）

@MainActor
@Observable
final class FilesPanelModel {
    enum Phase: Equatable { case idle, loading, loaded }
    private(set) var phase: Phase = .idle
    /// 已展开目录的子项（key = 发起的 path；值 = 应答帧）。
    private(set) var listings: [String: DirListingFrame] = [:]
    /// 展开中的目录（chevron 朝向）。
    private(set) var expanded: Set<String> = []
    private(set) var rootResolved: String?
    /// WS 通道与分发面（App 壳装配；nil = 纯离线/无通道态）。
    private var wsChannel: EngineSendChannel?
    private var liveEngine: LiveUpdateEngine?
    /// 当前取数会话（loadRoot 时传入——会话可能晚于壳装配到达）。
    private var sessionId: String?
    /// 最近一次请求的 path（dirListing 本地错误帧无 path 键 → 回退关联）。
    private var lastRequestedPath: String?
    /// 在飞应答续期物（path → continuation；超时/应答双方都在 MainActor 收束）。
    private var pending: [String: CheckedContinuation<DirListingFrame, Never>] = [:]

    func configure(wsChannel: EngineSendChannel?, liveEngine: LiveUpdateEngine?) {
        self.wsChannel = wsChannel
        self.liveEngine = liveEngine
        liveEngine?.setDirListingHandler { [weak self] frame in
            Task { @MainActor in self?.handleListing(frame) }
        }
        // 清理面：handler 弱引用 self——模型释放后为 no-op，无需 deinit 反注册
        //（deinit 是 nonisolated，摸 MainActor 存储属性会撞 Swift 隔离检查）。
    }

    var rootLabel: String {
        if let r = rootResolved, !r.isEmpty {
            let parts = r.split(separator: "/")
            return parts.last.map(String.init) ?? r
        }
        return "Explorer"
    }

    /// 拉根目录（path "." = 会话项目根本身；sessionId = 引擎当前激活会话（缺席
    /// 取最近会话）——explorer 根按会话解析，WsFileOpsHandlers.scala:98）。
    func loadRoot(sessionId: String?) async {
        guard wsChannel != nil, let sessionId, !sessionId.isEmpty else {
            phase = .idle
            // E2E 诚实读数：缺哪条腿写哪条（离线启动 = 无通道；空镜像 = 无会话）。
            NSLog("B9DATA files err=\(wsChannel == nil ? "no-ws-channel" : "no-session")")
            return
        }
        self.sessionId = sessionId
        phase = .loading
        expanded = ["."]
        rootResolved = nil
        listings = [:]
        if let frame = await requestListing(path: ".") {
            rootResolved = frame.resolvedPath
            listings["."] = frame
        }
        phase = .loaded
        NSLog("B9DATA files root=\(rootResolved ?? "-") rootErr=\(listings["."]?.error ?? "-")")
    }

    /// 重试腿（失败/超时后重拉根目录——复用首次 loadRoot 存下的会话 id）。
    func reload() async {
        await loadRoot(sessionId: sessionId)
    }

    func toggle(_ path: String) {
        if expanded.contains(path) {
            expanded.remove(path)
        } else {
            expanded.insert(path)
            if listings[path] == nil {
                Task { await loadChildren(path) }
            }
        }
    }

    private func loadChildren(_ path: String) async {
        guard let frame = await requestListing(path: path) else { return }
        listings[path] = frame
    }

    /// listDir 请求（fire-frame + 应答续期物；5s 超时 = error 帧兜底）。
    /// 发送失败直接返回 error 帧（不进续期物）——应答续期物只在发送成功后挂，
    /// 收束路径仅 handleListing / 超时兜底两条，杜绝续期物泄漏。
    private func requestListing(path: String) async -> DirListingFrame? {
        guard let channel = wsChannel, let sessionId else { return nil }
        lastRequestedPath = path
        do {
            try await channel.sendEventFrame(SendFrameFactory.listDir(sessionId: sessionId, path: path))
        } catch {
            return DirListingFrame(path: path, resolvedPath: nil, entries: [], error: "发送失败：\(error)")
        }
        return await withCheckedContinuation { (c: CheckedContinuation<DirListingFrame, Never>) in
            pending[path] = c
            scheduleTimeout(path: path)
        }
    }

    /// 超时兜底（requestListing 发起后挂 5s；先到先收束）。
    func scheduleTimeout(path: String) {
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            self.failPending(path: path, message: "目录读取超时")
        }
    }

    private func failPending(path: String, message: String) {
        guard let c = pending.removeValue(forKey: path) else { return }
        c.resume(returning: DirListingFrame(path: path, resolvedPath: nil, entries: [], error: message))
    }

    private func handleListing(_ frame: DirListingFrame) {
        // 本地成功帧带 path；本地错误帧 {type:"dirListing",error} 无 path 键 →
        // 回退最近请求的 path 关联（UI 串行取数，同刻至多一在飞请求）。
        let key = frame.path ?? lastRequestedPath ?? "."
        guard let c = pending.removeValue(forKey: key) else { return }
        c.resume(returning: frame)
    }

    func entries(for path: String) -> [DirListingFrame.Entry] {
        listings[path]?.entries ?? []
    }

    func errorText(for path: String) -> String? {
        listings[path]?.error
    }
}

struct FilesPanelView: View {
    let model: FilesPanelModel

    var body: some View {
        VStack(spacing: 0) {
            RailPanelHeader(title: model.rootLabel)
            content
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("文件面板")
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .idle:
            RailEmptyState(text: "未连接引擎：文件树按会话项目根取数（WS 数据面）")
        case .loading:
            RailEmptyState(text: "读取中…")
        case .loaded:
            treeList
        }
    }

    private var treeList: some View {
        ScrollView {
            VStack(spacing: DS.space(named: "hair")) {
                if let err = model.errorText(for: "."), !err.isEmpty {
                    RailEmptyState(text: "项目根读取失败", detail: err) {
                        Task { await model.reload() }
                    }
                } else {
                    FileTreeChildren(model: model, path: ".", depth: 0)
                }
            }
            .padding(.horizontal, DS.space(named: "s2"))
            .padding(.top, DS.space(named: "s1"))
            .padding(.bottom, DS.space(named: "s3"))
        }
    }
}

/// 树行族递归子树（独立 struct——函数递归会撞 opaque-type 自引用；结构体经具体
/// 类型递归成立。explorer.js makeExplorerRow 858-879：缩进 = depth*14 + 8；目录 =
/// chevron 12 + folder 图标 15 + label；文件 = 图标 14 + label；行间无分隔线）。
private struct FileTreeChildren: View {
    let model: FilesPanelModel
    let path: String
    let depth: Int

    var body: some View {
        let dirEntries = model.entries(for: path).filter { $0.isDir }
        let fileEntries = model.entries(for: path).filter { !$0.isDir }
        ForEach(dirEntries) { e in
            let childPath = Self.joinPath(parent: path, name: e.name)
            treeRow(name: e.name, isDir: true, depth: depth,
                    expanded: model.expanded.contains(childPath)) {
                model.toggle(childPath)
            }
            if model.expanded.contains(childPath) {
                if let err = model.errorText(for: childPath), !err.isEmpty {
                    Text(err)
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.statusError)
                        .lineLimit(1)
                        .padding(.leading, CGFloat(depth + 1) * 14 + 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    FileTreeChildren(model: model, path: childPath, depth: depth + 1)
                }
            }
        }
        ForEach(fileEntries) { e in
            treeRow(name: e.name, isDir: false, depth: depth, expanded: false) {}
        }
    }

    private func treeRow(name: String, isDir: Bool, depth: Int, expanded: Bool,
                         onTap: @escaping () -> Void) -> some View {
        Button(action: onTap) {
            HStack(spacing: DS.space(named: "s1")) {
                if isDir {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(DS.frameTextDim)
                        .frame(width: 12)
                } else {
                    Color.clear.frame(width: 12)
                }
                Image(systemName: isDir ? "folder.fill" : "doc.text")
                    .font(.system(size: isDir ? 13 : 12))
                    .foregroundStyle(isDir ? DS.injected.opacity(0.85) : DS.frameTextMuted)
                Text(name)
                    .font(DS.font(named: "body"))
                    .foregroundStyle(DS.frameText)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.leading, CGFloat(depth) * 14 + 8)
            .padding(.trailing, DS.space(named: "s1"))
            .frame(height: 26)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isDir ? "文件夹：\(name)" : "文件：\(name)")
    }

    static func joinPath(parent: String, name: String) -> String {
        if parent == "." { return name }
        return parent + "/" + name
    }
}

// MARK: - 项目页（projectTab.js / projectPanel.css .project-card）

@MainActor
@Observable
final class ProjectsPanelModel {
    enum Phase: Equatable { case idle, loading, loaded, failed(String) }
    private(set) var phase: Phase = .idle
    private(set) var projects: [ProjectRowDTO] = []
    var hasCredential = true
    private var api: (any EngineAPI)?

    func configure(api: (any EngineAPI)?, hasCredential: Bool) {
        self.api = api
        self.hasCredential = hasCredential
    }

    func reload() async {
        guard let api, hasCredential else {
            phase = .idle
            NSLog("B9DATA projects err=unconfigured")
            return
        }
        phase = .loading
        do {
            let page = try await api.projects()
            projects = page.projects
        } catch {
            phase = .failed(ContactsPanelModel.errorText(error))
            NSLog("B9DATA projects err=\(ContactsPanelModel.errorText(error))")
            return
        }
        phase = .loaded
        NSLog("B9DATA projects rows=\(projects.count)")
    }
}

/// 主栏项目页（projectPanel.css：卡片 surface 底 radius xl · 头 pad 10·14 + 发丝底
/// · 字段行 label 76 / 12·500 + 值 12；空态 .team-empty + CTA）。
struct ProjectsPageView: View {
    let model: ProjectsPanelModel

    var body: some View {
        Group {
            switch model.phase {
            case .idle:
                RailEmptyState(text: "未配置引擎凭据：登录后查看项目")
            case .loading where model.projects.isEmpty:
                RailEmptyState(text: "读取中…")
            case .failed(let msg):
                RailEmptyState(text: "项目读取失败", detail: msg) {
                    Task { await model.reload() }
                }
            default:
                if model.projects.isEmpty {
                    VStack(spacing: DS.space(named: "s2")) {
                        Text("还没有项目")
                            .font(DS.font(named: "subtitle").weight(.semibold))
                            .foregroundStyle(DS.frameTextMuted)
                        Text("在任意 Bot 对话中直接让它帮你创建项目，或点击右上角「+」新建。")
                            .font(DS.font(named: "hint"))
                            .foregroundStyle(DS.frameTextDim)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ScrollView {
                        LazyVStack(spacing: DS.space(named: "s3")) {
                            ForEach(model.projects) { p in
                                projectCard(p)
                            }
                        }
                        .padding(.horizontal, DS.space(named: "s4"))
                        .padding(.vertical, DS.space(named: "s3"))
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task { await model.reload() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("项目页")
    }

    private func projectCard(_ p: ProjectRowDTO) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: DS.space(named: "s2")) {
                Text(p.name)
                    .font(DS.font(named: "body").weight(.semibold))
                    .foregroundStyle(DS.frameTextBright)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let bots = p.botNames, !bots.isEmpty {
                    Text(bots.joined(separator: " · "))
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextDim)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            Rectangle().fill(DS.glassBorder).frame(height: 1)
            VStack(alignment: .leading, spacing: 7) {
                fieldRow("工作区", value: p.workspace, mono: true)
                fieldRow("Agent 文件", value: p.agentFile, mono: true)
                fieldRow("描述", value: p.description, mono: false)
                if let created = p.createdAt, created > 0 {
                    fieldRow("创建于", value: Self.dateText(created), mono: false)
                }
            }
            .padding(.horizontal, 14)
            .padding(.top, 10)
            .padding(.bottom, 12)
        }
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
            .fill(DS.surface.opacity(0.9)))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
            .strokeBorder(DS.border, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("项目：\(p.name)")
    }

    /// 字段行（projectPanel.css .project-field 40-76：label flex 0 0 76 · 12/500 ·
    /// 值 12 单行省略；mono 档走等宽）。
    private func fieldRow(_ label: String, value: String?, mono: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DS.space(named: "inline")) {
            Text(label)
                .font(DS.font(named: "hint").weight(.medium))
                .foregroundStyle(DS.frameTextDim)
                .frame(width: 76, alignment: .leading)
            Text(value ?? "—")
                .font(mono ? .system(size: 12, design: .monospaced) : DS.font(named: "hint"))
                .foregroundStyle(DS.frameText)
                .lineLimit(1)
                .truncationMode(.middle)
                .textSelection(.enabled)
            Spacer(minLength: 0)
        }
        .frame(minHeight: 24)
    }

    static func dateText(_ ms: Int64) -> String {
        let d = Date(timeIntervalSince1970: TimeInterval(ms) / 1000)
        let f = DateFormatter()
        f.dateFormat = "yyyy年M月d日"
        return f.string(from: d)
    }
}

// MARK: - 插件页（plugins.js renderPlugins / .plugins-card）

@MainActor
@Observable
final class PluginsPanelModel {
    enum Phase: Equatable { case idle, loading, loaded, failed(String) }
    private(set) var phase: Phase = .idle
    private(set) var plugins: [PluginManifestDTO] = []
    private(set) var rejectedCount: Int = 0
    var expandedIds: Set<String> = []
    var hasCredential = true
    private var api: (any EngineAPI)?

    func configure(api: (any EngineAPI)?, hasCredential: Bool) {
        self.api = api
        self.hasCredential = hasCredential
    }

    func reload() async {
        guard let api, hasCredential else {
            phase = .idle
            NSLog("B9DATA plugins err=unconfigured")
            return
        }
        phase = .loading
        do {
            let page = try await api.plugins()
            plugins = page.plugins.sorted { $0.name < $1.name }
            rejectedCount = page.rejected.count
        } catch {
            phase = .failed(ContactsPanelModel.errorText(error))
            NSLog("B9DATA plugins err=\(ContactsPanelModel.errorText(error))")
            return
        }
        phase = .loaded
        NSLog("B9DATA plugins rows=\(plugins.count) rejected=\(rejectedCount)")
    }

    func toggleExpand(_ id: String) {
        if expandedIds.contains(id) {
            expandedIds.remove(id)
        } else {
            expandedIds.insert(id)
        }
    }
}

/// 主栏插件页（plugins.js .plugins-topbar + .plugins-card；卡头 = puzzle 图标 +
/// 名 + builtin/type pill + vX·author + 状态 pill + chevron；展开 = 描述 + skills）。
struct PluginsPageView: View {
    let model: PluginsPanelModel

    var body: some View {
        Group {
            switch model.phase {
            case .idle:
                RailEmptyState(text: "未配置引擎凭据：登录后查看插件")
            case .loading where model.plugins.isEmpty:
                RailEmptyState(text: "读取中…")
            case .failed(let msg):
                RailEmptyState(text: "插件读取失败", detail: msg) {
                    Task { await model.reload() }
                }
            default:
                if model.plugins.isEmpty {
                    VStack(spacing: DS.space(named: "s2")) {
                        Text("暂无插件")
                            .font(DS.font(named: "subtitle").weight(.semibold))
                            .foregroundStyle(DS.frameTextMuted)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ScrollView {
                        LazyVStack(spacing: DS.space(named: "s2")) {
                            topStats
                            ForEach(model.plugins) { p in
                                pluginCard(p)
                            }
                        }
                        .padding(.horizontal, DS.space(named: "s4"))
                        .padding(.vertical, DS.space(named: "s3"))
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task { await model.reload() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("插件页")
    }

    /// 顶栏计数（plugins.js topStatsHtml：N 个插件 · 派发中 M）。
    private var topStats: some View {
        HStack(spacing: DS.space(named: "s2")) {
            Text("插件")
                .font(DS.font(named: "title"))
                .foregroundStyle(DS.frameTextBright)
            Text("\(model.plugins.count) 个 · 派发中 \(model.plugins.filter(\.enabled).count)")
                .font(DS.font(named: "hint"))
                .foregroundStyle(DS.frameTextDim)
            Spacer(minLength: 0)
        }
    }

    private func pluginCard(_ p: PluginManifestDTO) -> some View {
        let expanded = model.expandedIds.contains(p.id)
        return VStack(spacing: 0) {
            Button {
                model.toggleExpand(p.id)
            } label: {
                HStack(spacing: DS.space(named: "s2")) {
                    Image(systemName: "puzzlepiece.extension")
                        .font(.system(size: 13))
                        .foregroundStyle(DS.frameTextMuted)
                    Text(p.name)
                        .font(DS.font(named: "body").weight(.semibold))
                        .foregroundStyle(DS.frameTextBright)
                        .lineLimit(1)
                    if p.builtin == true {
                        miniPill("内置")
                    }
                    if let kind = p.kind, !kind.isEmpty {
                        miniPill(kind)
                    }
                    Spacer(minLength: 0)
                    Text("v\(p.version ?? "?")\(p.author.map { " · \($0)" } ?? "")")
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextDim)
                        .lineLimit(1)
                    statePill(enabled: p.enabled, blocked: p.blocked == true)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(DS.frameTextDim)
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded {
                VStack(alignment: .leading, spacing: DS.space(named: "s2")) {
                    Text(p.description ?? "（无描述）")
                        .font(DS.font(named: "hint"))
                        .foregroundStyle(DS.frameText)
                        .fixedSize(horizontal: false, vertical: true)
                    if let skills = p.skills, !skills.isEmpty {
                        VStack(alignment: .leading, spacing: DS.space(named: "s1")) {
                            Text("Skills (\(skills.count))")
                                .font(DS.font(named: "meta").weight(.medium))
                                .foregroundStyle(DS.frameTextDim)
                            ForEach(Array(skills.enumerated()), id: \.offset) { _, s in
                                HStack(alignment: .firstTextBaseline, spacing: DS.space(named: "s1")) {
                                    Text(s.id ?? "-")
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundStyle(DS.injected)
                                    Text(s.description ?? "")
                                        .font(DS.font(named: "meta"))
                                        .foregroundStyle(DS.frameTextMuted)
                                        .lineLimit(1)
                                    Spacer(minLength: 0)
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 12)
            }
        }
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
            .fill(DS.surface.opacity(0.9)))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
            .strokeBorder(DS.border, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("插件：\(p.name)，\(p.enabled ? "已启用" : "已停用")")
    }

    private func miniPill(_ text: String) -> some View {
        Text(text)
            .font(DS.font(named: "meta"))
            .foregroundStyle(DS.frameTextDim)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(DS.etchedBg, in: Capsule())
    }

    private func statePill(enabled: Bool, blocked: Bool) -> some View {
        Text(blocked ? "已封禁" : (enabled ? "启用" : "停用"))
            .font(DS.font(named: "meta"))
            .foregroundStyle(blocked ? DS.statusError : (enabled ? DS.statusSuccess : DS.frameTextDim))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(DS.etchedBg, in: Capsule())
            .overlay(Capsule().strokeBorder(DS.glassBorder, lineWidth: 1))
    }
}

// MARK: - 用量浮层（usageDashboard.js buildShell / usage.css #usage-dashboard）

@MainActor
@Observable
final class UsagePanelModel {
    enum Phase: Equatable { case idle, loading, loaded, failed(String) }
    enum RangeKind: String, CaseIterable {
        case day = "今天"
        case week = "近7天"
        case month = "近30天"
        case quarter = "近90天"
    }
    private(set) var phase: Phase = .idle
    private(set) var aggregate: UsageAggregate?
    var range: RangeKind = .week {
        didSet { Task { await reload() } }
    }
    var hasCredential = true
    private var api: (any EngineAPI)?

    func configure(api: (any EngineAPI)?, hasCredential: Bool) {
        self.api = api
        self.hasCredential = hasCredential
    }

    func reload() async {
        guard let api, hasCredential else {
            phase = .idle
            NSLog("B9DATA usage err=unconfigured")
            return
        }
        phase = .loading
        let cal = Calendar.current
        let now = Date()
        let from: Date
        switch range {
        case .day: from = cal.startOfDay(for: now)
        case .week: from = cal.date(byAdding: .day, value: -7, to: now) ?? now
        case .month: from = cal.date(byAdding: .day, value: -30, to: now) ?? now
        case .quarter: from = cal.date(byAdding: .day, value: -90, to: now) ?? now
        }
        do {
            aggregate = try await api.usageAggregate(
                dim: "day",
                fromMs: Int64(from.timeIntervalSince1970 * 1000),
                toMs: Int64(now.timeIntervalSince1970 * 1000),
                provider: filterProvider.isEmpty ? nil : filterProvider,
                model: filterModel.isEmpty ? nil : Self.modelFilterOf(filterModel),
                agent: filterAgent.isEmpty ? nil : filterAgent)
        } catch {
            phase = .failed(ContactsPanelModel.errorText(error))
            NSLog("B9DATA usage err=\(ContactsPanelModel.errorText(error))")
            return
        }
        phase = .loaded
        NSLog("B9DATA usage rows=\(aggregate?.count ?? 0) buckets=\(aggregate?.buckets.count ?? 0)")
        await loadHeatmap()
    }

    // MARK: B-11 ② 年度热力图（usageDashboard.js:38/:102-109/:746-789/:1076-1090 同构：
    //   GitHub 式天×周日历——53 列周 × 7 行天（行首 = 周日），窗口止于今天、起于
    //   52 周前那周的周日；数据 = GET /api/usage/aggregate?dim=day 全年桶；
    //   分档 = costLevel 0/<1e6/<1e7/<1e8/≥1e8（值=输入+输出）与 hitLevel 命中率
    //   <25/<50/<75/≥75（无缓存数据→0）。

    enum HeatmapMode: String, CaseIterable {
        case cost = "用量"
        case hit = "命中"
    }

    /// 测试注入口（internal setter 仅供 UsageHeatmapTests 注桶；视图面只读消费纪律
    /// 由用法守住——生产路径只有 loadHeatmap 落值）。
    var heatmapByDate: [String: UsageBucketDTO] = [:]
    private(set) var heatmapLoaded = false
    private(set) var heatmapError: String?
    var heatmapMode: HeatmapMode = .cost
    private var heatmapLoading = false

    /// 年窗口（web yearWindow :102-109）：返回 (格起点=周日, to=排他上界)。
    static func heatmapWindow(now: Date = Date(), calendar: Calendar = .current) -> (gridStart: Date, to: Date) {
        let startOfToday = calendar.startOfDay(for: now)
        let weekday = calendar.component(.weekday, from: startOfToday) // 1=周日
        let thisSunday = calendar.date(byAdding: .day, value: -(weekday - 1), to: startOfToday)!
        let gridStart = calendar.date(byAdding: .day, value: -7 * 52, to: thisSunday)!
        let to = calendar.date(byAdding: .day, value: 1, to: startOfToday)!
        return (gridStart, to)
    }

    /// 53 列周 × 7 行天网格（行序 = 周日..周六；末列未来日 = nil 空）。
    static func heatmapGrid(now: Date = Date(), calendar: Calendar = .current) -> [[Date?]] {
        let startOfToday = calendar.startOfDay(for: now)
        let (gridStart, _) = heatmapWindow(now: now, calendar: calendar)
        var cols: [[Date?]] = []
        for w in 0..<53 {
            var col: [Date?] = []
            for d in 0..<7 {
                let date = calendar.date(byAdding: .day, value: w * 7 + d, to: gridStart)!
                col.append(date <= startOfToday ? date : nil)
            }
            cols.append(col)
        }
        return cols
    }

    /// 本地日键（引擎 dim=day key "YYYY-MM-DD" JVM 本地时区同形）。
    static func dayKey(_ date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// costLevel（usageDashboard.js:1076-1082 逐值）。
    static func costLevel(input: Int64, output: Int64) -> Int {
        let v = input + output
        if v <= 0 { return 0 }
        if v < 1_000_000 { return 1 }
        if v < 10_000_000 { return 2 }
        if v < 100_000_000 { return 3 }
        return 4
    }

    /// hitLevel（usageDashboard.js:1083-1090：无缓存数据→0；命中率四档）。
    static func hitLevel(input: Int64, cacheRead: Int64, cacheWrite: Int64) -> Int {
        guard input > 0, cacheRead + cacheWrite > 0 else { return 0 }
        let rate = Double(cacheRead) / Double(input)
        if rate < 0.25 { return 1 }
        if rate < 0.50 { return 2 }
        if rate < 0.75 { return 3 }
        return 4
    }

    /// 格档位（按当前模式；缺桶 = 0 档）。
    func level(for date: Date, calendar: Calendar = .current) -> Int {
        guard let b = heatmapByDate[Self.dayKey(date, calendar: calendar)] else { return 0 }
        return switch heatmapMode {
        case .cost: Self.costLevel(input: b.inputTokens ?? 0, output: b.outputTokens ?? 0)
        case .hit: Self.hitLevel(input: b.inputTokens ?? 0, cacheRead: b.cacheReadTokens ?? 0,
                                 cacheWrite: b.cacheWriteTokens ?? 0)
        }
    }

    /// 全年热力桶取数（dim=day；随面板 reload 一次）。B-12 ③：维度筛选同构 web
    /// loadHeatmap（usageDashboard.js:746-789）——total = 全量 dim=day；model/agent =
    /// 显式筛选值优先、否则年窗 rank 聚合 Top-1 定目标，再以目标过滤拉 dim=day 重着色。
    func loadHeatmap() async {
        guard let api, hasCredential, !heatmapLoading else { return }
        heatmapLoading = true
        defer { heatmapLoading = false }
        let win = Self.heatmapWindow()
        let fromMs = Int64(win.gridStart.timeIntervalSince1970 * 1000)
        let toMs = Int64(win.to.timeIntervalSince1970 * 1000)
        do {
            // 筛选选项源（未过滤年窗 rank 聚合；web populateFilterOptions :815-838 的
            // 「配置 ∪ 实际用量」在原生取「实际用量」面——配置面缺引擎解析，诚实近似）。
            let provAgg = try await api.usageAggregate(
                dim: "provider", fromMs: fromMs, toMs: toMs, provider: nil, model: nil, agent: nil)
            let modelAgg = try await api.usageAggregate(
                dim: "provider_model", fromMs: fromMs, toMs: toMs, provider: nil, model: nil, agent: nil)
            let agentAgg = try await api.usageAggregate(
                dim: "agent", fromMs: fromMs, toMs: toMs, provider: nil, model: nil, agent: nil)
            providerOptions = Self.rankKeys(provAgg)
            modelOptions = Self.rankKeys(modelAgg)
            agentOptions = Self.rankKeys(agentAgg)

            // 维度目标（web :750-770 同构）：显式筛选值优先，否则 rank Top-1。
            var targetFilters: (provider: String?, model: String?, agent: String?) = (nil, nil, nil)
            switch heatDim {
            case .total:
                heatDimValue = ""
            case .model:
                let target = filterModel.isEmpty ? Self.topKey(modelAgg) : filterModel
                heatDimValue = target
                targetFilters = (Self.providerOf(target), Self.modelNameOf(target), nil)
            case .agent:
                let target = filterAgent.isEmpty ? Self.topKey(agentAgg) : filterAgent
                heatDimValue = target
                targetFilters = (nil, nil, target.isEmpty ? nil : target)
            }
            let agg = try await api.usageAggregate(
                dim: "day", fromMs: fromMs, toMs: toMs,
                provider: filterProvider.isEmpty ? targetFilters.provider : filterProvider,
                model: filterModel.isEmpty ? targetFilters.model : Self.modelFilterOf(filterModel),
                agent: filterAgent.isEmpty ? targetFilters.agent : filterAgent)
            heatmapByDate = Dictionary(agg.buckets.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
            heatmapLoaded = true
            heatmapError = nil
            let nonZero = agg.buckets.filter { ($0.inputTokens ?? 0) + ($0.outputTokens ?? 0) > 0 }.count
            var dist = [0, 0, 0, 0, 0]
            for b in agg.buckets {
                dist[Self.costLevel(input: b.inputTokens ?? 0, output: b.outputTokens ?? 0)] += 1
            }
            // E2E 读数行（B-11 ②）：桶数/非零天/cost 档分布——闸门读真话。
            NSLog("B11USAGE heatmap buckets=\(agg.buckets.count) nonZero=\(nonZero) costLevels=\(dist)")
            // E2E 读数行（B-12 ③）：维度/目标/筛选/选项源——闸门读真话。
            NSLog("B12USAGE dim=\(heatDim.rawValue) target=\(heatDimValue.isEmpty ? "-" : heatDimValue) " +
                  "filters=\(filterProvider.isEmpty ? "-" : filterProvider)/\(filterModel.isEmpty ? "-" : filterModel)/" +
                  "\(filterAgent.isEmpty ? "-" : filterAgent) " +
                  "options=prov:\(providerOptions.count) model:\(modelOptions.count) agent:\(agentOptions.count)")
            // E2E 脚手架（B-13 ①）：级联腿——先选 provider（rank Top-1，模型键被清），
            // 下一轮取数落位后选该 provider 首个模型键（复合键绑定 provider+model）。
            if e2eCascadeAuto, !providerOptions.isEmpty {
                switch e2eCascadeStage {
                case 0:
                    e2eCascadeStage = 1
                    let p = providerOptions[0]
                    filterProvider = p
                    NSLog("B13CASCADE step=provider provider=\(p) modelCleared=\(filterModel.isEmpty) " +
                          "groups=\(Self.modelGroups(modelOptions).count)")
                case 1:
                    e2eCascadeStage = 2
                    let groups = Self.modelGroups(modelOptions)
                    let pick = groups.first { $0.provider == filterProvider }?.keys.first
                        ?? groups.first?.keys.first ?? ""
                    selectModelFilter(pick)
                    NSLog("B13CASCADE step=model provider=\(filterProvider) model=\(filterModel) " +
                          "groups=\(groups.count) keys=\(modelOptions.count)")
                default:
                    break
                }
            }
            // E2E 脚手架（B-12）：自动点开当日分时曲线（读数腿/截图腿；一次性）。
            if e2eCurveAuto, curveDate == nil {
                selectCell(dayKey: Self.dayKey(Date()))
            }
        } catch {
            heatmapLoaded = false
            heatmapError = ContactsPanelModel.errorText(error)
            NSLog("B11USAGE heatmap err=\(heatmapError!)")
        }
    }

    // MARK: B-12 ③ 维度筛选 + 分时曲线（usageDashboard.js v1.3 ruling ⑤/③ 同构）

    /// 热力图维度（web heatDim 'total'|'model'|'agent' ruling ⑤；model 用
    /// provider_model 复合键 Top-1）。
    enum HeatDim: String, CaseIterable {
        case total = "全部"
        case model = "模型"
        case agent = "智能体"
    }

    var heatDim: HeatDim = .total {
        didSet { Task { await loadHeatmap() } }
    }
    /// 全局精确匹配筛选（web filters :50；'' = 全部）。
    /// provider 变更即清模型筛选（web :365-370：复合键绑定 provider+model，
    /// 换 provider 后旧模型键必然失效）；清空触发 filterModel.didSet 重载，
    /// 无模型键时自身重载——单次变更恰好一次取数。
    /// B-13 ①：级联选模型（selectModelFilter）经 suppressFilterCascade 旁路
    /// didSet，provider+model 同拍落定、恰好一次取数（web :379-391 同域）。
    private var suppressFilterCascade = false
    var filterProvider = "" {
        didSet {
            if suppressFilterCascade { return }
            if !filterModel.isEmpty { filterModel = "" }
            else { Task { await loadHeatmap() } }
        }
    }
    /// 模型筛选 = provider_model 复合键「provider/model」。
    var filterModel = "" {
        didSet {
            if suppressFilterCascade { return }
            Task { await loadHeatmap() }
        }
    }
    var filterAgent = "" {
        didSet { Task { await loadHeatmap() } }
    }

    /// 级联选模型（web onChange :379-391 同域）：复合键一次绑定 provider+model
    /// （先选 provider 再选模型；选中模型带 provider，与 web ps.value 同步同构），
    /// 旁路 didSet 后单次取数。'' = 仅清模型键（provider 保持——web 清模型不清
    /// provider）。
    func selectModelFilter(_ composite: String) {
        if composite.isEmpty {
            filterModel = ""
            return
        }
        suppressFilterCascade = true
        filterProvider = Self.providerOf(composite) ?? "unknown"
        filterModel = composite
        suppressFilterCascade = false
        Task { await loadHeatmap() }
    }
    /// 维度当前着色值（'' = total 视图；web heatDimValue :48）。
    private(set) var heatDimValue = ""
    /// 筛选选项源（未过滤年窗 rank 桶键，costEquivalent 降序）。
    private(set) var providerOptions: [String] = []
    private(set) var modelOptions: [String] = []
    private(set) var agentOptions: [String] = []
    /// 级联分组视图（B-13 ①：modelOptions → provider 分组、保 rank 首现序；
    /// web syncModelPicker :852-867 的 group=provider 同构——级联二级菜单面）。
    var modelOptionsGrouped: [(provider: String, keys: [String])] {
        Self.modelGroups(modelOptions)
    }

    /// 分时曲线状态（web curveDate :70 / loadCurve :1264）：选中格日键；nil = 收起。
    var curveDate: String?
    private(set) var curveBuckets: [UsageBucketDTO] = []
    private(set) var curveError: String?
    /// E2E 脚手架（B-12）：STANDKIT_E2E_USAGE_CURVE=1 热力图落位后自动点开当日
    /// 分时曲线（simctl 无法注入点按；缺席 = 零开销）。
    var e2eCurveAuto = false
    /// E2E 脚手架（B-13 ①）：STANDKIT_E2E_USAGE_CASCADE=1 选项落位后自动走级联
    /// （先 provider 后模型；缺席 = 零开销）。阶段机见 loadHeatmap。
    var e2eCascadeAuto = false
    private var e2eCascadeStage = 0
    /// E2E 脚手架（B-13 ②）：STANDKIT_E2E_USAGE_DRILL=1 分时曲线就位后自动开下钻
    /// 并翻三维度（agent→model→provider；缺席 = 零开销）。
    var e2eDrillAuto = false
    private var e2eDrillStage = 0

    /// 点格开关曲线（同格再点 = 收起；web 点格载入分时面同语义）。B-13 ②：收起
    /// 曲线连带收起下钻（web closeCurve :1255-1257 → closeDrill）；换格且下钻在场
    /// = 换日重载（web 保持旧数据，原生重载更诚实）。
    func selectCell(dayKey: String) {
        if curveDate == dayKey {
            curveDate = nil
            curveBuckets = []
            closeDrill()
        } else {
            curveDate = dayKey
            if drillOpen { Task { await loadDrill() } }
            Task { await loadCurve(dayKey) }
        }
    }

    /// 分时桶取数（web loadCurve :1264-1295：dim=hour、当日窗、带全局筛选 +
    /// 维度目标过滤——曲线与热力图同色口径）。
    func loadCurve(_ dateKey: String) async {
        guard let api, hasCredential else { return }
        guard let dayStart = Self.dayStartMs(dateKey) else { return }
        do {
            let f = effectiveFilters()
            let agg = try await api.usageAggregate(
                dim: "hour", fromMs: dayStart, toMs: dayStart + 86_400_000,
                provider: f.provider, model: f.model, agent: f.agent)
            curveBuckets = agg.buckets
            curveError = nil
            if curveDate == dateKey {
                let peak = Self.peakHour(of: agg.buckets)
                NSLog("B12CURVE date=\(dateKey) buckets=\(agg.buckets.count) peak=\(peak.0) max=\(peak.1)")
                // E2E 脚手架（B-13 ②）：曲线就位后自动开下钻（agent 维起步）。
                if e2eDrillAuto, !drillOpen {
                    e2eDrillStage = 1
                    openDrill()
                }
            }
        } catch {
            curveError = ContactsPanelModel.errorText(error)
            NSLog("B12CURVE date=\(dateKey) err=\(curveError!)")
        }
    }

    // MARK: B-13 ② 点格下钻（web openDrill/closeDrill/loadDrill :1387-1464 同构）

    /// 下钻维度（web drillDim 'agent'|'provider'|'model'；model 查询走
    /// provider_model 复合键）。
    enum DrillDim: String, CaseIterable {
        case agent = "智能体"
        case provider = "来源"
        case model = "模型"
    }

    /// 下钻维度（web drillDim :72）。
    var drillDim: DrillDim = .agent {
        didSet { if drillOpen { Task { await loadDrill() } } }
    }
    /// 下钻抽屉开合（web drillOpen :71）。
    private(set) var drillOpen = false
    /// 下钻桶（当前 curveDate 日窗 + 同过滤面）。
    private(set) var drillBuckets: [UsageBucketDTO] = []
    private(set) var drillError: String?
    /// agent 维度行内类别明细（web renderAgentKeyCell dim=category 二次聚合；
    /// 键 = agent key，翻日/翻维即清）。
    private(set) var drillCategories: [String: [UsageBucketDTO]] = [:]
    private(set) var drillCategoryLoading: Set<String> = []

    func openDrill() {
        guard !drillOpen else { return }
        drillOpen = true
        Task { await loadDrill() }
    }

    func closeDrill() {
        drillOpen = false
        drillBuckets = []
        drillError = nil
        drillCategories = [:]
    }

    /// 全局筛选 + 维度目标的正交过滤参数（loadCurve/loadDrill/loadDrillCategory
    /// 共用；web fp + dimFp :1404-1405 同域）。
    private func effectiveFilters() -> (provider: String?, model: String?, agent: String?) {
        var targetFilters: (provider: String?, model: String?, agent: String?) = (nil, nil, nil)
        switch heatDim {
        case .total:
            break
        case .model:
            targetFilters = (Self.providerOf(heatDimValue), Self.modelNameOf(heatDimValue), nil)
        case .agent:
            targetFilters = (nil, nil, heatDimValue.isEmpty ? nil : heatDimValue)
        }
        return (
            filterProvider.isEmpty ? targetFilters.provider : filterProvider,
            filterModel.isEmpty ? targetFilters.model : Self.modelFilterOf(filterModel),
            filterAgent.isEmpty ? targetFilters.agent : filterAgent)
    }

    func loadDrill() async {
        guard let api, hasCredential, drillOpen, let dateKey = curveDate,
              let dayStart = Self.dayStartMs(dateKey) else { return }
        do {
            let f = effectiveFilters()
            let agg = try await api.usageAggregate(
                dim: Self.drillQueryDim(drillDim), fromMs: dayStart, toMs: dayStart + 86_400_000,
                provider: f.provider, model: f.model, agent: f.agent)
            guard drillOpen, curveDate == dateKey else { return }
            drillBuckets = agg.buckets
            drillError = nil
            drillCategories = [:]
            // E2E 读数行（B-13 ②）：日键/维度/行数——闸门读真话。
            NSLog("B13DRILL date=\(dateKey) dim=\(drillDim.rawValue) rows=\(agg.buckets.count)")
            // E2E 脚手架（B-13 ②）：翻维腿 agent→model→provider（各记一行）。
            if e2eDrillAuto {
                switch e2eDrillStage {
                case 1:
                    e2eDrillStage = 2
                    drillDim = .model
                case 2:
                    e2eDrillStage = 3
                    drillDim = .provider
                default:
                    break
                }
            }
        } catch {
            guard drillOpen else { return }
            drillError = ContactsPanelModel.errorText(error)
            NSLog("B13DRILL err=\(drillError!)")
        }
    }

    /// agent 维度行内类别明细取数（web renderAgentKeyCell :1652-1659：dim=category
    /// + agent=<key> 覆写 agent 目标，同窗口同过滤；结果缓存，翻日/翻维清空）。
    func loadDrillCategory(_ agentKey: String) async {
        guard let api, hasCredential, drillOpen, let dateKey = curveDate,
              let dayStart = Self.dayStartMs(dateKey), drillCategories[agentKey] == nil,
              !drillCategoryLoading.contains(agentKey) else { return }
        drillCategoryLoading.insert(agentKey)
        defer { drillCategoryLoading.remove(agentKey) }
        let f = effectiveFilters()
        do {
            let agg = try await api.usageAggregate(
                dim: "category", fromMs: dayStart, toMs: dayStart + 86_400_000,
                provider: f.provider, model: f.model, agent: agentKey)
            guard drillOpen, curveDate == dateKey else { return }
            drillCategories[agentKey] = agg.buckets
            NSLog("B13CAT agent=\(agentKey) rows=\(agg.buckets.count)")
        } catch {
            NSLog("B13CAT err=\(ContactsPanelModel.errorText(error))")
        }
    }

    // MARK: B-12 ③ 纯函数面（测试钉住；web 同构换算）

    /// rank 聚合桶键（costEquivalent 降序；web pickTop :720-726 同域）。
    static func rankKeys(_ agg: UsageAggregate) -> [String] {
        agg.buckets
            .sorted { ($0.costEquivalent ?? 0) > ($1.costEquivalent ?? 0) }
            .map(\.key)
    }

    /// Top-1 桶键（rank 首位；无桶 = ''）。
    static func topKey(_ agg: UsageAggregate) -> String {
        rankKeys(agg).first ?? ""
    }

    /// 复合键 → provider 过滤值（首个「/」前段；无「/」= 整键 unknown 段缺席 → nil）。
    static func providerOf(_ composite: String) -> String? {
        guard let idx = composite.firstIndex(of: "/") else { return nil }
        let p = String(composite[..<idx])
        return (p.isEmpty || p == "unknown") ? nil : p
    }

    /// 复合键 → model 过滤值（首个「/」后段；无「/」= 整键）。
    static func modelNameOf(_ composite: String) -> String? {
        guard let idx = composite.firstIndex(of: "/") else { return composite.isEmpty ? nil : composite }
        let m = String(composite[composite.index(after: idx)...])
        return m.isEmpty ? nil : m
    }

    /// 模型筛选复合键 → model 过滤参数（复合键 provider 段随 provider 筛选下发）。
    static func modelFilterOf(_ composite: String) -> String? {
        modelNameOf(composite)
    }

    /// 日键 → 当日 0 点 epoch ms（本地时区；引擎 from/to 同域）。
    static func dayStartMs(_ dateKey: String, calendar: Calendar = .current) -> Int64? {
        let parts = dateKey.split(separator: "-")
        guard parts.count == 3, let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]),
              var comp = calendar.date(from: DateComponents(year: y, month: m, day: d)) else { return nil }
        comp = calendar.startOfDay(for: comp)
        return Int64(comp.timeIntervalSince1970 * 1000)
    }

    /// 小时桶解析（key "YYYY-MM-DDTHH:00" → 0...23；web :1306 slice(11,13) 同域）。
    static func hourKey(_ bucketKey: String) -> Int? {
        guard bucketKey.count >= 13 else { return nil }
        let hh = bucketKey.dropFirst(11).prefix(2)
        return Int(hh)
    }

    /// 峰值小时与峰值总量（web renderCurveBars :1309-1314 同构；max>0 才有峰）。
    static func peakHour(of buckets: [UsageBucketDTO]) -> (Int, Int64) {
        var byHour: [Int: Int64] = [:]
        for b in buckets {
            guard let h = hourKey(b.key) else { continue }
            byHour[h, default: 0] += (b.inputTokens ?? 0) + (b.outputTokens ?? 0)
        }
        var peak = (0, Int64(0))
        for (h, v) in byHour.sorted(by: { $0.key < $1.key }) where v > peak.1 {
            peak = (h, v)
        }
        return peak
    }

    /// 24 小时槽总量（缺桶 = 0；值 = 输入+输出，web totalOf 同口径）。
    static func curveTotals(_ buckets: [UsageBucketDTO]) -> [Int64] {
        var out = [Int64](repeating: 0, count: 24)
        for b in buckets {
            guard let h = hourKey(b.key), h >= 0, h < 24 else { continue }
            out[h] += (b.inputTokens ?? 0) + (b.outputTokens ?? 0)
        }
        return out
    }

    // MARK: B-13 ① 级联纯函数面（测试钉住；web 同构换算）

    /// 复合键按 provider 分组（web populateFilterOptions :821-831 addModel 同域：
    /// 无「/」的裸键 provider 段为空 = 跳过；组序 = rank 首现序，组内保 rank 序）。
    static func modelGroups(_ compositeKeys: [String]) -> [(provider: String, keys: [String])] {
        var order: [String] = []
        var byProvider: [String: [String]] = [:]
        for key in compositeKeys {
            guard let idx = key.firstIndex(of: "/") else { continue }
            let p = String(key[..<idx])
            guard !p.isEmpty else { continue }
            if byProvider[p] == nil {
                order.append(p)
                byProvider[p] = []
            }
            byProvider[p]?.append(key)
        }
        return order.map { ($0, byProvider[$0] ?? []) }
    }

    /// 来源显示标签（web providerDisplayLabel :282-286 同构：unknown/空 = 未知来源）。
    static func providerOptionLabel(_ provider: String) -> String {
        let p = provider.trimmingCharacters(in: .whitespaces)
        return p.isEmpty || p.lowercased() == "unknown" ? "未知来源" : p
    }

    // MARK: B-13 ② 下钻纯函数面（测试钉住；web 同构换算）

    /// 下钻查询维度（web loadDrill :1445：model → provider_model，其余原样）。
    /// 引擎维度词表 = agent|provider|model|provider_model（HealthRoutes.scala:345）；
    /// DrillDim.rawValue 是显示标签（中文），查询串须显式映射——测试钉住。
    static func drillQueryDim(_ dim: DrillDim) -> String {
        switch dim {
        case .agent: return "agent"
        case .provider: return "provider"
        case .model: return "provider_model"
        }
    }

    /// 命中率（web hitRateOf :154-156 同构：input<=0 = nil）。
    static func hitRateOf(_ b: UsageBucketDTO) -> Double? {
        guard let input = b.inputTokens, input > 0 else { return nil }
        return Double(b.cacheReadTokens ?? 0) / Double(input) * 100
    }

    /// 命中率排行（web renderRank :1466-1471 同构）：有命中率数据的桶按命中率
    /// 降序；Top-5 + (行数 >5 时) 末 5 反序。
    static func drillRankRows(_ buckets: [UsageBucketDTO])
        -> (top: [(key: String, rate: Double)], bottom: [(key: String, rate: Double)]) {
        let withData = buckets
            .compactMap { b -> (key: String, rate: Double)? in
                guard let rate = hitRateOf(b) else { return nil }
                return (b.key, rate)
            }
            .sorted { $0.rate > $1.rate }
        let top = Array(withData.prefix(5))
        let bottom = withData.count > 5 ? Array(withData.suffix(5).reversed()) : []
        return (top, bottom)
    }

    /// 下钻表行（web renderTable :1514 同构）：总量（输入+输出）降序 Top-10。
    static func drillTableRows(_ buckets: [UsageBucketDTO]) -> [UsageBucketDTO] {
        buckets
            .sorted {
                (($0.inputTokens ?? 0) + ($0.outputTokens ?? 0))
                    > (($1.inputTokens ?? 0) + ($1.outputTokens ?? 0))
            }
            .prefix(10)
            .map { $0 }
    }

    /// 类别名（web categoryLabel :230-236 zh 词表 :3378-3382 同构；未知键原样）。
    static func categoryLabel(_ rawKey: String) -> String {
        switch rawKey.trimmingCharacters(in: .whitespaces).lowercased() {
        case "default": return "Bot 自身会话"
        case "subagent": return "子智能体"
        case "small-llm": return "小 LLM"
        case "temp": return "临时会话"
        case "system": return "未归属"
        default: return rawKey
        }
    }
}

/// 用量浮层（usage.css #usage-overlay 7-18 容器 transparent 无压暗；卡
/// #usage-dashboard 20-34：width min(92vw,720) · maxHeight 86vh · radius xl ·
/// 玻璃底 · ud 头（关闭钮 + 标题）；本批接合计面：分段区段 + 合计卡栅；
/// 热力图/曲线 = 诚实占位行）。
struct UsageOverlayView: View {
    let model: UsagePanelModel
    let onClose: () -> Void
    /// B-13 ②：agent 行类别明细展开集（视图本地；翻日/翻维即清）。
    @State private var expandedAgentKeys: Set<String> = []

    var body: some View {
        ZStack {
            // 背板点击关闭（web backdrop mousedown 同语义；transparent 无压暗）。
            Color.clear
                .contentShape(Rectangle())
                .onTapGesture { onClose() }
            VStack(spacing: DS.space(named: "s3")) {
                header
                filtersRow
                content
                honestNote
            }
            .frame(width: min(720, 720))
            .frame(maxHeight: 620)
            .padding(DS.space(named: "s4"))
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous))
            .background(DS.glassFill, in: RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
                .strokeBorder(DS.glassBorder, lineWidth: 1))
            .shadow(color: .black.opacity(0.10), radius: 24, y: 8)
            .onTapGesture {} // 卡内点击不透传背板
        }
        .onExitCommand { onClose() } // Esc 关闭（web Esc 同语义）
        .accessibilityElement(children: .contain)
        .accessibilityLabel("用量看板")
    }

    private var header: some View {
        HStack {
            Text("用量看板")
                .font(DS.font(named: "title"))
                .foregroundStyle(DS.frameTextBright)
            Spacer(minLength: 0)
            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(DS.frameTextMuted)
                    .frame(width: 28, height: 28)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("关闭")
        }
    }

    /// 区段分段（usageDashboard.js .ud-stats segmented 1d/1w/1m/3m）。
    private var filtersRow: some View {
        HStack(spacing: DS.space(named: "s1")) {
            ForEach(UsagePanelModel.RangeKind.allCases, id: \.self) { r in
                Button {
                    model.range = r
                } label: {
                    Text(r.rawValue)
                        .font(DS.font(named: "hint"))
                        .foregroundStyle(model.range == r ? DS.frameTextBright : DS.frameTextMuted)
                        .padding(.horizontal, DS.space(named: "s2"))
                        .frame(height: 24)
                        .background(
                            Capsule().fill(model.range == r ? DS.rowActive : Color.clear))
                }
                .buttonStyle(.plain)
            }
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .idle:
            RailEmptyState(text: "未配置引擎凭据：登录后查看用量")
        case .loading where model.aggregate == nil:
            RailEmptyState(text: "读取中…")
        case .failed(let msg):
            RailEmptyState(text: "用量读取失败", detail: msg) {
                Task { await model.reload() }
            }
        default:
            if let agg = model.aggregate,
               (agg.count ?? 0) == 0,
               agg.totalInput.map({ $0 == 0 }) ?? true {
                RailEmptyState(text: "暂无用量数据", detail: "完成一次 AI 对话后，此处将开始统计")
            } else if let agg = model.aggregate {
                summaryGrid(agg)
                heatmapSection
            }
        }
    }

    /// 合计卡栅（usage.css .ud-summary 卡栅；值来自 aggregate 合计键）。
    private func summaryGrid(_ agg: UsageAggregate) -> some View {
        let cards: [(String, String)] = [
            ("输入 tokens", Self.tokenText(agg.totalInput)),
            ("输出 tokens", Self.tokenText(agg.totalOutput)),
            ("缓存读", Self.tokenText(agg.totalCacheRead)),
            ("请求数", agg.count.map { String($0) } ?? "0"),
        ]
        return LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible()),
                                   GridItem(.flexible()), GridItem(.flexible())],
                         spacing: DS.space(named: "s2")) {
            ForEach(cards, id: \.0) { card in
                VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                    Text(card.0)
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextDim)
                    Text(card.1)
                        .font(DS.font(named: "subtitle").weight(.semibold))
                        .foregroundStyle(DS.frameTextBright)
                        .monospacedDigit()
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(DS.space(named: "s2"))
                .background(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
                    .fill(DS.surface.opacity(0.72)))
                .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
                    .strokeBorder(DS.glassBorder, lineWidth: 1))
            }
        }
    }

    // MARK: B-11 ② 年度热力图（usage.css .ud-grid/.ud-week/.ud-cell 191-277：
    //   桌面格 11px；53 列周 × 7 行天；亮 level-1..4 = sapphire α .15/.32/.55/.85、
    //   暗 rgba(120,160,220,α) .25/.45/.68/.92；level-0 = etched；hit-0 加 45° 斜纹）。

    private let heatCell: CGFloat = 11
    private let heatGap: CGFloat = 2

    /// 热力图区段：维度切换（B-12 ③）+ 模式切换 + 筛选行 + 月份标尺 + 网格 +
    /// 图例 + 分时曲线（web #usage-heatwrap/#usage-filters/#usage-grid/
    /// #usage-months/#usage-legend/#usage-curve 同构）。
    @ViewBuilder
    private var heatmapSection: some View {
        if model.heatmapLoaded {
            VStack(alignment: .leading, spacing: DS.space(named: "s2")) {
                HStack(spacing: DS.space(named: "s1")) {
                    Text("近一年")
                        .font(DS.font(named: "hint").weight(.medium))
                        .foregroundStyle(DS.frameText)
                    Spacer(minLength: 0)
                    ForEach(UsagePanelModel.HeatDim.allCases, id: \.self) { d in
                        Button {
                            model.heatDim = d
                        } label: {
                            Text(d.rawValue)
                                .font(DS.font(named: "meta"))
                                .foregroundStyle(model.heatDim == d ? DS.frameTextBright : DS.frameTextMuted)
                                .padding(.horizontal, DS.space(named: "s2"))
                                .frame(height: 22)
                                .background(Capsule().fill(model.heatDim == d ? DS.rowActive : Color.clear))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("热力图维度：\(d.rawValue)")
                    }
                    ForEach(UsagePanelModel.HeatmapMode.allCases, id: \.self) { m in
                        Button {
                            model.heatmapMode = m
                        } label: {
                            Text(m.rawValue)
                                .font(DS.font(named: "meta"))
                                .foregroundStyle(model.heatmapMode == m ? DS.frameTextBright : DS.frameTextMuted)
                                .padding(.horizontal, DS.space(named: "s2"))
                                .frame(height: 22)
                                .background(Capsule().fill(model.heatmapMode == m ? DS.rowActive : Color.clear))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("热力图模式：\(m.rawValue)")
                    }
                }
                usageFilterRow
                ScrollView(.horizontal, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 3) {
                        heatmapMonths
                        heatmapGrid
                    }
                }
                heatmapLegend
                if model.curveDate != nil {
                    curveSection
                    if model.drillOpen {
                        drillSection
                    }
                }
            }
            .padding(DS.space(named: "s2"))
            .background(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
                .fill(DS.surface.opacity(0.72)))
            .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
                .strokeBorder(DS.glassBorder, lineWidth: 1))
        } else if let err = model.heatmapError {
            Text("热力图读取失败：\(err)")
                .font(DS.font(named: "meta"))
                .foregroundStyle(DS.frameTextDim)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// 维度筛选行（web .ud-filters #usage-filter-provider/model/agent :357-405 同构：
    /// 来源/模型/智能体三选，'' = 全部；B-13 ①：模型 = 级联二级菜单（provider 分组
    /// Section + 复合键选择，选中即绑定 provider+model——web standSelect 同域），
    /// provider 变更清模型键的语义在模型层 didSet）。
    private var usageFilterRow: some View {
        HStack(spacing: DS.space(named: "s1")) {
            usageFilterMenu(
                label: "来源", selection: model.filterProvider,
                options: model.providerOptions, display: UsagePanelModel.providerOptionLabel) {
                model.filterProvider = $0
            }
            modelCascadeMenu
            usageFilterMenu(
                label: "智能体", selection: model.filterAgent, options: model.agentOptions) {
                model.filterAgent = $0
            }
            Spacer(minLength: 0)
        }
    }

    /// 模型级联菜单（B-13 ①，web standSelect 级联同构：'' 全部 + provider 分组
    /// Section，组内 = 「provider/model」复合键；选择走 selectModelFilter——
    /// provider+model 同拍绑定，恰好一次取数）。
    private var modelCascadeMenu: some View {
        let groups = model.modelOptionsGrouped
        return Menu {
            Button("全部") { model.selectModelFilter("") }
            ForEach(groups, id: \.provider) { group in
                Section(group.provider) {
                    ForEach(group.keys, id: \.self) { key in
                        Button(Self.modelOptionLabel(key)) { model.selectModelFilter(key) }
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text("模型")
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextMuted)
                Text(model.filterModel.isEmpty ? "全部" : Self.modelOptionLabel(model.filterModel))
                    .font(DS.font(named: "meta").weight(.medium))
                    .foregroundStyle(DS.frameTextBright)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.system(size: 8, weight: .medium))
                    .foregroundStyle(DS.frameTextMuted)
            }
            .padding(.horizontal, DS.space(named: "s2"))
            .frame(height: 22)
            .background(Capsule().fill(DS.surface.opacity(0.6)))
            .overlay(Capsule().strokeBorder(DS.glassBorder, lineWidth: 1))
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityLabel("用量筛选：模型")
    }

    /// 复合键显示（usageDashboard.js:287 模型维度行身份同构：`provider · 模型名`）。
    static func modelOptionLabel(_ composite: String) -> String {
        guard let idx = composite.firstIndex(of: "/") else { return composite }
        let p = composite[..<idx], m = composite[composite.index(after: idx)...]
        let provider = p.isEmpty || p == "unknown" ? "未知来源" : String(p)
        return "\(provider) · \(m)"
    }

    /// 下拉筛选（web ud-select glass-control 同域：胶囊 + 标签·值·箭头）。
    private func usageFilterMenu(label: String, selection: String, options: [String],
                                 display: ((String) -> String)? = nil,
                                 onChange: @escaping (String) -> Void) -> some View {
        Menu {
            Button("全部") { onChange("") }
            ForEach(options, id: \.self) { opt in
                Button(display?(opt) ?? opt) { onChange(opt) }
            }
        } label: {
            HStack(spacing: 4) {
                Text(label)
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextMuted)
                Text(selection.isEmpty ? "全部" : (display?(selection) ?? selection))
                    .font(DS.font(named: "meta").weight(.medium))
                    .foregroundStyle(DS.frameTextBright)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.system(size: 8, weight: .medium))
                    .foregroundStyle(DS.frameTextMuted)
            }
            .padding(.horizontal, DS.space(named: "s2"))
            .frame(height: 22)
            .background(Capsule().fill(DS.surface.opacity(0.6)))
            .overlay(Capsule().strokeBorder(DS.glassBorder, lineWidth: 1))
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityLabel("用量筛选：\(label)")
    }

    /// 分时曲线段（web .ud-curve :312-353 + loadCurve/renderCurveBars :1264-1384 同构：
    /// 标题「M月d日 分时用量」+ 24 槽柱（常态 sapphire .55 档、峰值 .85 档 = 既有
    /// usageCell3/4 令牌零新增）+ 轴标 0/6/12/18/23 + 峰值注记）。
    @ViewBuilder
    private var curveSection: some View {
        VStack(alignment: .leading, spacing: DS.space(named: "s1")) {
            HStack {
                Text(curveTitle)
                    .font(DS.font(named: "hint").weight(.medium))
                    .foregroundStyle(DS.frameText)
                Spacer(minLength: 0)
                // B-13 ②：下钻开关（web .ud-drill-open「展开当日明细」:1277-1282 同位）。
                Button {
                    if model.drillOpen { model.closeDrill() } else { model.openDrill() }
                } label: {
                    Text(model.drillOpen ? "收起当日明细" : "展开当日明细")
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextBright)
                        .padding(.horizontal, DS.space(named: "s2"))
                        .frame(height: 22)
                        .background(Capsule().fill(DS.surface.opacity(0.6)))
                        .overlay(Capsule().strokeBorder(DS.glassBorder, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("当日明细")
                Button {
                    if let d = model.curveDate { model.selectCell(dayKey: d) }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(DS.frameTextMuted)
                        .frame(width: 20, height: 20)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("收起分时曲线")
            }
            if let err = model.curveError {
                Text("分时读取失败：\(err)")
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextDim)
            } else {
                curveBars
            }
        }
        .padding(DS.space(named: "s2"))
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
            .fill(DS.surface.opacity(0.72)))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
            .strokeBorder(DS.glassBorder, lineWidth: 1))
        .accessibilityLabel("分时曲线")
    }

    /// 下钻段（B-13 ②，web .ud-drill :360-433 + loadDrill/renderRank/renderTable
    /// :1399-1601 同构：标题 + 维度切换 + 命中率排行（最高/最低 5）+ 明细表
    /// （总量 Top-10，8 列 tabular-nums）+ agent 行类别展开（dim=category 二次聚合））。
    @ViewBuilder
    private var drillSection: some View {
        VStack(alignment: .leading, spacing: DS.space(named: "s1")) {
            HStack {
                Text(drillTitle)
                    .font(DS.font(named: "hint").weight(.medium))
                    .foregroundStyle(DS.frameText)
                Spacer(minLength: 0)
                ForEach(UsagePanelModel.DrillDim.allCases, id: \.self) { d in
                    Button {
                        model.drillDim = d
                    } label: {
                        Text(d.rawValue)
                            .font(DS.font(named: "meta"))
                            .foregroundStyle(model.drillDim == d ? DS.frameTextBright : DS.frameTextMuted)
                            .padding(.horizontal, DS.space(named: "s1"))
                            .frame(height: 22)
                            .background(Capsule().fill(model.drillDim == d ? DS.rowActive : Color.clear))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("下钻维度：\(d.rawValue)")
                }
                Button(action: { model.closeDrill() }) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(DS.frameTextMuted)
                        .frame(width: 20, height: 20)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("收起下钻明细")
            }
            if let err = model.drillError {
                HStack(spacing: DS.space(named: "s2")) {
                    Text("下钻读取失败：\(err)")
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextDim)
                    Button("重试") { Task { await model.loadDrill() } }
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextBright)
                        .buttonStyle(.plain)
                }
            } else if model.drillBuckets.isEmpty {
                Text("当日无该维度记录")
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextDim)
            } else {
                drillRank
                drillTable
            }
        }
        .padding(DS.space(named: "s2"))
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
            .fill(DS.surface.opacity(0.72)))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous)
            .strokeBorder(DS.glassBorder, lineWidth: 1))
        .accessibilityLabel("当日明细")
        // 翻日/翻维 = 行集换代，类别展开集即清（新行需重新展开再取数）。
        .onChange(of: model.curveDate) { _, _ in expandedAgentKeys = [] }
        .onChange(of: model.drillDim) { _, _ in expandedAgentKeys = [] }
    }

    private var drillTitle: String {
        guard let key = model.curveDate else { return "" }
        let parts = key.split(separator: "-").compactMap { Int($0) }
        let day = parts.count == 3 ? "\(parts[1])月\(parts[2])日" : key
        return "\(day) 明细"
    }

    /// 命中率排行（web renderRank :1466-1511 + .ud-rank-row 同构：键 | 条 | 值，
    /// 最高/最低两组；无数据行不出组）。
    @ViewBuilder
    private var drillRank: some View {
        let rows = UsagePanelModel.drillRankRows(model.drillBuckets)
        if !rows.top.isEmpty {
            VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                drillRankGroup("命中率最高", rows.top)
                if !rows.bottom.isEmpty { drillRankGroup("命中率最低", rows.bottom) }
            }
        }
    }

    private func drillRankGroup(_ title: String, _ rows: [(key: String, rate: Double)]) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(DS.font(named: "meta"))
                .foregroundStyle(DS.frameTextDim)
            ForEach(0..<rows.count, id: \.self) { i in
                let r = rows[i]
                HStack(spacing: DS.space(named: "s2")) {
                    Text(drillKeyDisplay(r.key, dim: model.drillDim))
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameText)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .frame(minWidth: 60, maxWidth: 140, alignment: .leading)
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(DS.etchedBg)
                            Capsule().fill(DS.usageCell3)
                                .frame(width: geo.size.width * min(max(r.rate, 2), 100) / 100)
                        }
                    }
                    .frame(height: 6)
                    Text(String(format: "%.1f%%", r.rate))
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextDim)
                        .monospacedDigit()
                        .frame(width: 52, alignment: .trailing)
                }
            }
        }
    }

    /// 明细表（web renderTable :1513-1601 + .ud-table 同构：总量 Top-10，8 列，
    /// 数字列右对齐 tabular；缓存写未上报 = 「未上报」，估算桶挂「估算」徽记，
    /// 键单元 tooltip 带推理 token（未上报如实录））。
    private var drillTable: some View {
        let rows = UsagePanelModel.drillTableRows(model.drillBuckets)
        return VStack(alignment: .leading, spacing: 0) {
            drillTableRowHeader
            ForEach(0..<rows.count, id: \.self) { i in
                drillTableRow(rows[i])
                if model.drillDim == .agent, expandedAgentKeys.contains(rows[i].key) {
                    drillCategoryRow(rows[i].key)
                }
            }
        }
    }

    private var drillTableRowHeader: some View {
        HStack(spacing: 0) {
            Text("维度键").drillColKey()
            Text("调用次数").drillColNum()
            Text("输入").drillColNum()
            Text("输出").drillColNum()
            Text("缓存读").drillColNum()
            Text("缓存写").drillColNum()
            Text("总消耗").drillColNum()
            Text("命中率").drillColNum(width: 52)
        }
        .font(DS.font(named: "meta"))
        .foregroundStyle(DS.frameTextDim)
        .padding(.vertical, DS.space(named: "hair"))
        .overlay(alignment: .bottom) { Rectangle().fill(DS.glassBorder).frame(height: 1) }
    }

    private func drillTableRow(_ b: UsageBucketDTO) -> some View {
        let total = (b.inputTokens ?? 0) + (b.outputTokens ?? 0)
        let unreported = b.cacheWriteReported == false
        let rate = UsagePanelModel.hitRateOf(b)
        return HStack(spacing: 0) {
            HStack(spacing: 4) {
                Text(drillKeyDisplay(b.key, dim: model.drillDim))
                    .lineLimit(1)
                    .truncationMode(.middle)
                if (b.estimatedCount ?? 0) > 0 {
                    Text("估算")
                        .font(.system(size: 8, weight: .medium))
                        .foregroundStyle(DS.frameTextDim)
                        .padding(.horizontal, 4)
                        .background(Capsule().fill(DS.etchedBg))
                }
                if model.drillDim == .agent {
                    Button {
                        if expandedAgentKeys.contains(b.key) {
                            expandedAgentKeys.remove(b.key)
                        } else {
                            expandedAgentKeys.insert(b.key)
                            Task { await model.loadDrillCategory(b.key) }
                        }
                    } label: {
                        Text(expandedAgentKeys.contains(b.key) ? "收起类别" : "展开类别")
                            .font(.system(size: 9))
                            .foregroundStyle(DS.frameTextBright)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("类别明细：\(drillKeyDisplay(b.key, dim: model.drillDim))")
                }
            }
            .help(drillKeyHelp(b))
            .drillColKey()
            Text(String(b.count ?? 0)).drillColNum()
            Text(Self.tokenText(b.inputTokens)).drillColNum()
            Text(Self.tokenText(b.outputTokens)).drillColNum()
            Text(Self.tokenText(b.cacheReadTokens)).drillColNum()
            Text(unreported ? "未上报" : Self.tokenText(b.cacheWriteTokens))
                .drillColNum()
                .foregroundStyle(unreported ? DS.frameTextDim : DS.frameText)
            Text(Self.tokenText(total)).drillColNum()
            Text(rate.map { String(format: "%.1f%%", $0) } ?? "—").drillColNum(width: 52)
        }
        .font(DS.font(named: "meta"))
        .foregroundStyle(DS.frameText)
        .monospacedDigit()
        .padding(.vertical, 2)
    }

    /// agent 行类别明细（web renderAgentKeyCell :1634-1681 dim=category 二次聚合
    /// 同构：类别名 | 总量 | 次数；加载中/空态如实出）。
    private func drillCategoryRow(_ agentKey: String) -> some View {
        Group {
            if let cats = model.drillCategories[agentKey] {
                let sorted = cats.sorted {
                    (($0.inputTokens ?? 0) + ($0.outputTokens ?? 0))
                        > (($1.inputTokens ?? 0) + ($1.outputTokens ?? 0))
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text("类别明细")
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextDim)
                    if sorted.isEmpty {
                        Text("—").font(DS.font(named: "meta")).foregroundStyle(DS.frameTextDim)
                    }
                    ForEach(0..<sorted.count, id: \.self) { i in
                        let c = sorted[i]
                        HStack(spacing: DS.space(named: "s2")) {
                            Text(UsagePanelModel.categoryLabel(c.key))
                                .font(DS.font(named: "meta"))
                                .foregroundStyle(DS.frameText)
                            Text(Self.tokenText((c.inputTokens ?? 0) + (c.outputTokens ?? 0)))
                                .font(DS.font(named: "meta"))
                                .foregroundStyle(DS.frameTextDim)
                                .monospacedDigit()
                            Text("\(c.count ?? 0)次")
                                .font(DS.font(named: "meta"))
                                .foregroundStyle(DS.frameTextDim)
                                .monospacedDigit()
                        }
                    }
                }
                .padding(.leading, DS.space(named: "s3"))
                .padding(.vertical, 2)
                .drillColKey()
            } else {
                Text("加载中…")
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextDim)
                    .drillColKey()
            }
        }
        .padding(.bottom, 2)
    }

    /// 下钻键显示（web :1487-1497/:1544-1550 同构：模型=「provider · 模型名」、
    /// 来源=未知来源兜底、agent=原键；bot 目录/头像面原生缺——诚实近似档）。
    private func drillKeyDisplay(_ key: String, dim: UsagePanelModel.DrillDim) -> String {
        switch dim {
        case .model: return Self.modelOptionLabel(key)
        case .provider: return UsagePanelModel.providerOptionLabel(key)
        case .agent: return key
        }
    }

    /// 键单元 tooltip（web reasoningTitle :1558-1561 同构：推理 token 缺席 = 未上报）。
    private func drillKeyHelp(_ b: UsageBucketDTO) -> String {
        guard let r = b.reasoningTokens else { return "推理 未上报" }
        return "推理 \(r)"
    }

    // MARK: B-13 ④ hit-0 斜纹（web usage.css:260-263 精确复刻）

    private var curveTitle: String {
        guard let key = model.curveDate else { return "" }
        let parts = key.split(separator: "-").compactMap { Int($0) }
        return parts.count == 3 ? "\(parts[1])月\(parts[2])日 分时用量" : key + " 分时用量"
    }

    /// 24 槽柱面（W 比例 web 504×132 slot21/bar15 → 原生 barW 13/gap 8×24 = 512；
    /// 槽总量 = 输入+输出，零值不出柱；峰值注记 web :1358-1367 同构）。
    private var curveBars: some View {
        let totals = UsagePanelModel.curveTotals(model.curveBuckets)
        let maxV = totals.max() ?? 0
        let peak = totals.firstIndex(of: maxV) ?? 0
        let baseH: CGFloat = 72
        return VStack(alignment: .leading, spacing: 4) {
            if maxV > 0 {
                Text("峰值 \(peak)时 · \(maxV.tokenCountText)")
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextDim)
            }
            HStack(alignment: .bottom, spacing: 8) {
                ForEach(0..<24, id: \.self) { h in
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .fill(totals[h] > 0 ? (h == peak ? DS.usageCell4 : DS.usageCell3) : DS.etchedBg)
                        .frame(width: 13,
                               height: totals[h] > 0 ? max(3, baseH * CGFloat(Double(totals[h]) / Double(max(1, maxV)))) : 2)
                }
            }
            HStack(spacing: 8) {
                ForEach(0..<24, id: \.self) { h in
                    Text([0, 6, 12, 18, 23].contains(h) ? String(format: "%02d", h) : " ")
                        .font(.system(size: 8))
                        .foregroundStyle(DS.frameTextDim)
                        .frame(width: 13, alignment: .center)
                }
            }
        }
    }

    /// 月份标尺（web #usage-months：每月 1 日所在周列顶标「M月」；与网格同滚动面）。
    private var heatmapMonths: some View {
        let grid = UsagePanelModel.heatmapGrid()
        let cal = Calendar.current
        return HStack(spacing: heatGap) {
            ForEach(0..<grid.count, id: \.self) { w in
                Text(monthLabel(col: grid[w], calendar: cal))
                    .font(.system(size: 8))
                    .foregroundStyle(DS.frameTextDim)
                    .frame(width: heatCell, alignment: .leading)
                    .fixedSize()
            }
        }
    }

    private func monthLabel(col: [Date?], calendar: Calendar) -> String {
        for d in col.compactMap({ $0 }) {
            let comps = calendar.dateComponents([.day, .month], from: d)
            if comps.day == 1 { return "\(comps.month ?? 0)月" }
        }
        return " "
    }

    /// 网格本体（列 = 周、行 = 周日..周六；hover tooltip = 日期·tokens·次数·命中率）。
    private var heatmapGrid: some View {
        let grid = UsagePanelModel.heatmapGrid()
        let cal = Calendar.current
        return HStack(spacing: heatGap) {
            ForEach(0..<grid.count, id: \.self) { w in
                VStack(spacing: heatGap) {
                    ForEach(0..<7, id: \.self) { d in
                        if let date = grid[w][d] {
                            heatCell(date, calendar: cal)
                        } else {
                            RoundedRectangle(cornerRadius: 2)
                                .fill(Color.clear)
                                .frame(width: heatCell, height: heatCell)
                        }
                    }
                }
            }
        }
    }

    /// 单格（分档着色 + tooltip；hit-0 加 web 精确复刻斜纹；点格开关分时曲线 +
    /// 下钻，选中格描环——web 点格载分时面同语义）。
    private func heatCell(_ date: Date, calendar: Calendar) -> some View {
        let level = model.level(for: date, calendar: calendar)
        let bucket = model.heatmapByDate[UsagePanelModel.dayKey(date, calendar: calendar)]
        let dayKey = UsagePanelModel.dayKey(date, calendar: calendar)
        let isHitZero = model.heatmapMode == .hit && level == 0
        let isSelected = model.curveDate == dayKey
        return RoundedRectangle(cornerRadius: 2, style: .continuous)
            .fill(Self.heatColor(level: level))
            .overlay {
                if isHitZero {
                    Self.hitZeroStripes(size: heatCell)
                }
            }
            .overlay {
                if isSelected {
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .strokeBorder(DS.frameTextBright, lineWidth: 1)
                }
            }
            .frame(width: heatCell, height: heatCell)
            .contentShape(Rectangle())
            .onTapGesture { model.selectCell(dayKey: dayKey) }
            .help(Self.heatTooltip(date: date, bucket: bucket, calendar: calendar))
            .accessibilityLabel(Self.heatTooltip(date: date, bucket: bucket, calendar: calendar))
    }

    /// hit-0 斜纹（B-13 ④，web usage.css:260-263 精确复刻）：repeating-linear-
    /// gradient(45deg, transparent 0 2px, rgba(128,128,128,.08) 2px 4px) 逐字换算
    /// ——2px 透明 + 2px 灰纹（128 灰 @8%）交替，条带「\」向（CSS 45deg 渐变轴
    /// 指向右上，色带与之垂直）；B-12 三线近似档斜向为「/」与 web 相反、纹色过重
    /// （0.30 vs 0.08），本批一并订正。
    static func hitZeroStripes(size: CGFloat) -> some View {
        let span = size * 2 // 覆盖旋转对角
        let pairs = Int(ceil(span / 4))
        return VStack(spacing: 0) {
            ForEach(0..<max(pairs, 1) * 2, id: \.self) { i in
                if i.isMultiple(of: 2) {
                    Color.clear.frame(height: 2)
                } else {
                    Rectangle()
                        .fill(Color(red: 128.0 / 255.0, green: 128.0 / 255.0, blue: 128.0 / 255.0)
                            .opacity(0.08))
                        .frame(height: 2)
                }
            }
        }
        .frame(width: span, height: span)
        .rotationEffect(.degrees(45))
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: 2, style: .continuous))
    }

    /// 分档取色（DS 令牌面：0 = etched；1..4 = usageCell1..4——亮暗两档由动态色解析）。
    static func heatColor(level: Int) -> Color {
        switch level {
        case 1: return DS.usageCell1
        case 2: return DS.usageCell2
        case 3: return DS.usageCell3
        case 4: return DS.usageCell4
        default: return DS.etchedBg
        }
    }

    /// tooltip 文案（web cellAria :1196-1205 同构：首行 日期·tokens·N×，
    /// 二行 输入/输出，三行 命中率（有缓存数据才出））。
    static func heatTooltip(date: Date, bucket: UsageBucketDTO?, calendar: Calendar) -> String {
        let day = dayText(date, calendar: calendar)
        guard let b = bucket else { return day + " · 0" }
        let input = b.inputTokens ?? 0, output = b.outputTokens ?? 0
        var lines = ["\(day) · \((input + output).tokenCountText) · \(b.count ?? 0)×"]
        lines.append("输入 \(input.tokenCountText) · 输出 \(output.tokenCountText)")
        if (b.cacheReadTokens ?? 0) + (b.cacheWriteTokens ?? 0) > 0, input > 0 {
            let rate = Int(((Double(b.cacheReadTokens ?? 0) / Double(input)) * 100).rounded())
            lines.append("命中率 \(rate)%")
        }
        return lines.joined(separator: "\n")
    }

    private static func dayText(_ date: Date, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.calendar = calendar
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "M月d日"
        return f.string(from: date)
    }

    /// 图例（web #usage-legend 1162-1174：五格 + 分档文案；zh 0·100万·1000万·1亿·1亿+）。
    private var heatmapLegend: some View {
        let labels = model.heatmapMode == .cost
            ? ["0", "100万", "1000万", "1亿", "1亿+"]
            : ["—", "25%", "50%", "75%", "100%"]
        return HStack(spacing: DS.space(named: "s1")) {
            Spacer(minLength: 0)
            ForEach(0..<5, id: \.self) { i in
                HStack(spacing: 3) {
                    RoundedRectangle(cornerRadius: 2)
                        .fill(Self.heatColor(level: i))
                        .frame(width: heatCell, height: heatCell)
                    Text(labels[i])
                        .font(.system(size: 9))
                        .foregroundStyle(DS.frameTextDim)
                }
            }
        }
    }

    private var honestNote: some View {
        Text("筛选选项源 = 实际用量（配置面缺，B-12 登记）；下钻 agent 键为原键（bot 目录/头像面缺）")
            .font(DS.font(named: "meta"))
            .foregroundStyle(DS.frameTextDim)
    }

    static func tokenText(_ v: Int64?) -> String {
        guard let v else { return "0" }
        if v >= 1_000_000 { return String(format: "%.1fM", Double(v) / 1_000_000) }
        if v >= 1_000 { return String(format: "%.1fk", Double(v) / 1_000) }
        return String(v)
    }
}

/// 热力图 tooltip 的 token 计数缩写（UsageOverlayView.tokenText 同口径；fileprivate
/// 面不外溢）。
extension Int64 {
    var tokenCountText: String { UsageOverlayView.tokenText(self) }
}

/// B-13 ② 下钻表列宽面（web .ud-table th/td padding+nowrap 同域）：键列左对齐
/// 可截断（min 90 / max 150），数字列定宽右对齐——值走 tokenText 缩写，整表
/// 不出横向滚动（web width:100% 同形）。
private extension View {
    func drillColKey() -> some View {
        frame(minWidth: 90, maxWidth: 150, alignment: .leading)
            .padding(.horizontal, DS.space(named: "s2"))
    }

    func drillColNum(width: CGFloat = 60) -> some View {
        frame(width: width, alignment: .trailing)
            .padding(.horizontal, DS.space(named: "s2"))
    }
}

// MARK: - 设置浮层（sidebar.js renderSettings / settingsRows.css——只读诚实面）

@MainActor
@Observable
final class SettingsPanelModel {
    var appearanceLabel: String = "跟随系统"
    var appVersion: String = "-"
    var credentialConfigured: Bool = false
    /// 引擎端点 host:port（不含任何凭据）。
    var engineEndpoint: String = "-"

    func configure(appearance: String?, appVersion: String, credentialConfigured: Bool,
                   engineEndpoint: String?) {
        if let appearance, !appearance.isEmpty { self.appearanceLabel = appearance }
        self.appVersion = appVersion
        self.credentialConfigured = credentialConfigured
        self.engineEndpoint = engineEndpoint ?? "-"
    }
}

/// 设置浮层（settingsRows.css .set-card/.set-nav 族：卡 pad 16/0 · 行高 44 ·
/// icon 20 盒 · label 单行省略 · 右值 + chevron；web 配置编辑面经 WS getConfig——
/// 本批 = 只读展示本机真实状态，编辑面诚实缺位横幅）。
struct SettingsOverlayView: View {
    let model: SettingsPanelModel
    let onClose: () -> Void

    var body: some View {
        ZStack {
            Color.clear
                .contentShape(Rectangle())
                .onTapGesture { onClose() }
            VStack(spacing: 0) {
                header
                ScrollView {
                    VStack(spacing: DS.space(named: "s3")) {
                        Text("配置编辑面未接：本窗只读展示本机真实状态（web 配置编辑经 WS getConfig，后续批次）")
                            .font(DS.font(named: "meta"))
                            .foregroundStyle(DS.frameTextDim)
                            .multilineTextAlignment(.center)
                        aboutCard
                        generalCard
                        advancedCard
                    }
                    .padding(DS.space(named: "s4"))
                }
            }
            .frame(width: min(560, 560))
            .frame(maxHeight: 560)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous))
            .background(DS.glassFill, in: RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "xl"), style: .continuous)
                .strokeBorder(DS.glassBorder, lineWidth: 1))
            .shadow(color: .black.opacity(0.10), radius: 24, y: 8)
            .onTapGesture {}
        }
        .onExitCommand { onClose() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("设置")
    }

    private var header: some View {
        HStack {
            Text("设置")
                .font(DS.font(named: "title"))
                .foregroundStyle(DS.frameTextBright)
            Spacer(minLength: 0)
            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(DS.frameTextMuted)
                    .frame(width: 28, height: 28)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("关闭")
        }
        .padding(.horizontal, DS.space(named: "s4"))
        .padding(.top, DS.space(named: "s3"))
    }

    private var aboutCard: some View {
        settingsCard("关于") {
            HStack(spacing: DS.space(named: "s2")) {
                ZStack {
                    Circle().fill(DS.inputBg)
                    Text("S")
                        .font(DS.font(named: "title"))
                        .foregroundStyle(DS.text)
                }
                .frame(width: 36, height: 36)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Stand")
                        .font(DS.font(named: "body").weight(.semibold))
                        .foregroundStyle(DS.frameTextBright)
                    Text("本机版本 \(model.appVersion)")
                        .font(DS.font(named: "hint"))
                        .foregroundStyle(DS.frameTextMuted)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, DS.space(named: "s4"))
            .padding(.vertical, DS.space(named: "s2"))
            settingRow("连接",
                       value: model.credentialConfigured ? "在线" : "离线",
                       systemImage: "antenna.radiowave.left.and.right")
            settingRow("引擎地址", value: model.engineEndpoint, systemImage: "server.rack")
        }
    }

    private var generalCard: some View {
        settingsCard("通用") {
            settingRow("外观", value: model.appearanceLabel, systemImage: "circle.lefthalf.filled")
        }
    }

    private var advancedCard: some View {
        settingsCard("高级") {
            settingRow("引擎凭据",
                       value: model.credentialConfigured ? "已配置（file-token）" : "未配置",
                       systemImage: "key")
        }
    }

    private func settingsCard(_ title: String, @ViewBuilder rows: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .font(DS.font(named: "hint").weight(.medium))
                .foregroundStyle(DS.frameTextDim)
                .padding(.horizontal, DS.space(named: "s4"))
                .padding(.top, DS.space(named: "s2"))
                .padding(.bottom, DS.space(named: "s1"))
            rows()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: DS.radius(named: "cardMd"), style: .continuous)
            .fill(DS.surface.opacity(0.72)))
        .overlay(RoundedRectangle(cornerRadius: DS.radius(named: "cardMd"), style: .continuous)
            .strokeBorder(DS.glassBorder, lineWidth: 1))
    }

    /// 只读行（settingsRows.css .set-nav 156-270：min-height 44 · pad-y 10 · pad-x 16 ·
    /// icon 20 盒 · label 单行省略 · 右值 muted；无 chevron = 非可展开行）。
    private func settingRow(_ label: String, value: String, systemImage: String) -> some View {
        HStack(spacing: DS.space(named: "s2")) {
            Image(systemName: systemImage)
                .font(.system(size: 13))
                .foregroundStyle(DS.frameTextMuted)
                .frame(width: 20, height: 20)
            Text(label)
                .font(DS.font(named: "body"))
                .foregroundStyle(DS.frameText)
                .lineLimit(1)
            Spacer(minLength: 0)
            Text(value)
                .font(DS.font(named: "hint"))
                .foregroundStyle(DS.frameTextMuted)
                .lineLimit(1)
                .textSelection(.enabled)
        }
        .padding(.horizontal, DS.space(named: "s4"))
        .padding(.vertical, 10)
        .frame(minHeight: 44)
    }
}

// MARK: - 主栏画布页签条（split.css .canvas-tab 1508-1560）

/// 画布页签条（web .canvas-tab：高 28 · radius chip(6) · fs-hint 12/500 · muted ·
/// 非活动 hover 底 · 活动玻璃白底 + frameText 字 + 发丝边 + 关闭钮；会话签 =
/// 关闭画布页回会话面）。
struct CanvasTabBar: View {
    let openTabs: [RailPanel]
    let activeTab: RailPanel?
    let onSelect: (RailPanel?) -> Void
    let onClose: (RailPanel) -> Void

    var body: some View {
        HStack(spacing: DS.space(named: "hair")) {
            tabChip(title: "会话", isActive: activeTab == nil) {
                onSelect(nil)
            }
            ForEach(openTabs, id: \.self) { p in
                tabChip(title: p.label, isActive: activeTab == p, closable: true) {
                    if activeTab == p {
                        onClose(p)
                    } else {
                        onSelect(p)
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, DS.space(named: "s2"))
        .padding(.vertical, DS.space(named: "s1"))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("画布页签")
    }

    private func tabChip(title: String, isActive: Bool, closable: Bool = false,
                         onTap: @escaping () -> Void) -> some View {
        Button(action: onTap) {
            HStack(spacing: DS.space(named: "s1")) {
                Text(title)
                    .font(DS.font(named: "hint").weight(.medium))
                    .foregroundStyle(isActive ? DS.frameTextBright : DS.frameTextMuted)
                    .lineLimit(1)
                if closable {
                    Image(systemName: "xmark")
                        .font(.system(size: 8, weight: .semibold))
                        .foregroundStyle(DS.frameTextDim)
                }
            }
            .padding(.horizontal, DS.space(named: "s2"))
            .frame(height: 28)
            .background(
                RoundedRectangle(cornerRadius: DS.radius(named: "chip"), style: .continuous)
                    .fill(isActive ? DS.rowHoverGlass : Color.clear))
            .overlay(
                RoundedRectangle(cornerRadius: DS.radius(named: "chip"), style: .continuous)
                    .strokeBorder(isActive ? DS.glassBorder : Color.clear, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("页签：\(title)\(isActive ? "（当前）" : "")")
    }
}

#endif

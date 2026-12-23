// 面板数据面（B-9 ①）：图标栏八入口面板的引擎取数契约——DTO 逐字段对齐引擎
// wire 实形（契约②），取数路径与 web 控制台同源（同一批 /api 端点）。
//
// 对齐锚点（改一侧必看另一侧；2026-12-24 逐项提取）：
//   - FriendsPage        ← nebflow/gateway/SocialRoutes.scala:209 `GET /api/friends`
//                          （FriendListResponse deriveEncoder NeblinkModel.scala:1741；
//                            FriendSummary 自定义 Encoder :1721-1738 —— display_name
//                            为 snake_case，remark/bio/muted/pinned 由网关本地注入）
//   - GroupInvitesPage   ← SocialRoutes.scala:1397 groupProxy 透传上游
//                          （信封 {"incoming":[…]}；行 inviteId/groupId/title/inviter/createdAt）
//   - RecordingsPage     ← nebflow/gateway/RecordingRoutes.scala:308 `GET /api/recordings`
//                          （RecordingRecord.asSummary RecordingStore.scala:60-84；
//                            status ∈ queued|submitting|running|completed|failed|cancelled）
//   - RecordingEnginesPage ← RecordingRoutes.scala:554 `GET /api/recording-engines`
//                          （{ok, engines[], defaultEngineId, backupEngineId, …}）
//   - CanvasFavoritesPage ← nebflow/gateway/CanvasFavoritesRoutes.scala:218
//                          （{version, list:[{path,title,savedAt}]}，normalizeEntry :64-77）
//   - ProjectsPage       ← nebflow/gateway/ProjectsRoutes.scala:163 `GET /api/projects`
//                          （{projects, unmounted, dataRoot}；行 id/name/workspace/…）
//   - PluginsPage        ← nebflow/gateway/PresenceRoutes.scala:2647 `GET /api/plugins`
//                          （approvalManifest PluginRegistry.scala:398-490，32 键恒写；
//                            本端只解码渲染面子集——加宽纪律：缺键安全）
//   - UsageAggregate     ← nebflow/gateway/HealthRoutes.scala:337 `GET /api/usage/aggregate`
//                          （UsageAggregate deriveEncoder UsageRecordStore.scala:112-123；
//                            bucket = UsageBucket :79-96，dim=day key "YYYY-MM-DD"）
// 加宽纪律：全部 decodeIfPresent（引擎恒写键缺省也不炸）；未知键忽略。
// 鉴权：与 /api/sessions 同族（withAuth → Bearer file-token）——凭据值只经请求头
// 出站（EngineRequestFactory.finalize），不打日志不落盘。

import Foundation

// MARK: - 联系人（GET /api/friends + /api/groups/invites）

public struct FriendsPage: Codable, Equatable, Sendable {
    public var friends: [FriendSummaryDTO]
    public var incoming: [FriendRequestDTO]
    public var outgoing: [OutgoingRequestDTO]

    public init(friends: [FriendSummaryDTO] = [], incoming: [FriendRequestDTO] = [],
                outgoing: [OutgoingRequestDTO] = []) {
        self.friends = friends
        self.incoming = incoming
        self.outgoing = outgoing
    }
}

/// 引擎 FriendSummary wire 镜像（NeblinkModel.scala:1721-1738 键面逐字）。
public struct FriendSummaryDTO: Codable, Equatable, Sendable, Identifiable {
    public let userId: String
    public let username: String?
    /// wire 键 display_name（snake_case——自定义 Encoder 逐字）。
    public let displayName: String?
    public let avatar: String?
    public let since: Int64?
    public let blocked: Bool
    public let remark: String?
    public let bio: String?
    public let muted: Bool?
    public let pinned: Bool?

    public var id: String { userId }
    /// 显示名（web friendName 同序：remark 优先 → display_name → username → userId）。
    public var label: String {
        if let remark, !remark.isEmpty { return remark }
        if let displayName, !displayName.isEmpty { return displayName }
        if let username, !username.isEmpty { return username }
        return userId
    }

    enum CodingKeys: String, CodingKey {
        case userId, username
        case displayName = "display_name"
        case avatar, since, blocked, remark, bio, muted, pinned
    }

    public init(userId: String, username: String? = nil, displayName: String? = nil,
                avatar: String? = nil, since: Int64? = nil, blocked: Bool = false,
                remark: String? = nil, bio: String? = nil, muted: Bool? = nil, pinned: Bool? = nil) {
        self.userId = userId
        self.username = username
        self.displayName = displayName
        self.avatar = avatar
        self.since = since
        self.blocked = blocked
        self.remark = remark
        self.bio = bio
        self.muted = muted
        self.pinned = pinned
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        userId = try c.decodeIfPresent(String.self, forKey: .userId) ?? ""
        username = try c.decodeIfPresent(String.self, forKey: .username)
        displayName = try c.decodeIfPresent(String.self, forKey: .displayName)
        avatar = try c.decodeIfPresent(String.self, forKey: .avatar)
        since = try c.decodeIfPresent(Int64.self, forKey: .since)
        blocked = try c.decodeIfPresent(Bool.self, forKey: .blocked) ?? false
        remark = try c.decodeIfPresent(String.self, forKey: .remark)
        bio = try c.decodeIfPresent(String.self, forKey: .bio)
        muted = try c.decodeIfPresent(Bool.self, forKey: .muted)
        pinned = try c.decodeIfPresent(Bool.self, forKey: .pinned)
    }
}

public struct FriendRequestDTO: Codable, Equatable, Sendable {
    public let requestId: String?
    public let from: FriendSummaryDTO?
    public let note: String?
    public let createdAt: Int64?
}

public struct OutgoingRequestDTO: Codable, Equatable, Sendable {
    public let requestId: String?
    public let to: FriendSummaryDTO?
    public let createdAt: Int64?
}

/// `GET /api/groups/invites` 上游透传信封（键面 {"incoming":[…]}——web
/// friendsApi.js:1605-1611 normalizeInvitesEnvelope 同源）。
public struct GroupInvitesPage: Codable, Equatable, Sendable {
    public var incoming: [GroupInviteDTO]

    public init(incoming: [GroupInviteDTO] = []) { self.incoming = incoming }
}

public struct GroupInviteDTO: Codable, Equatable, Sendable {
    public let inviteId: String?
    public let groupId: String?
    public let title: String?
    public let inviter: FriendSummaryDTO?
    public let createdAt: Int64?
}

// MARK: - 录音（GET /api/recordings + /api/recording-engines）

public struct RecordingsPage: Codable, Equatable, Sendable {
    public var ok: Bool?
    public var recordings: [RecordingRowDTO]

    public init(ok: Bool? = nil, recordings: [RecordingRowDTO] = []) {
        self.ok = ok
        self.recordings = recordings
    }
}

/// 引擎 RecordingRecord.asSummary wire 镜像（RecordingStore.scala:60-84；
/// 本端解码渲染面子集——id/title/状态/进度/时长/引擎/错误，其余键忽略）。
public struct RecordingRowDTO: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String?
    public let createdAtMs: Int64?
    public let updatedAtMs: Int64?
    public let status: String?
    public let progress: Double?
    public let etaS: Double?
    public let engineId: String?
    public let engineName: String?
    public let usedBackupEngine: Bool?
    public let durationS: Double?
    public let error: RecordingErrorDTO?

    public init(id: String, title: String? = nil, createdAtMs: Int64? = nil,
                updatedAtMs: Int64? = nil, status: String? = nil, progress: Double? = nil,
                etaS: Double? = nil, engineId: String? = nil, engineName: String? = nil,
                usedBackupEngine: Bool? = nil, durationS: Double? = nil,
                error: RecordingErrorDTO? = nil) {
        self.id = id
        self.title = title
        self.createdAtMs = createdAtMs
        self.updatedAtMs = updatedAtMs
        self.status = status
        self.progress = progress
        self.etaS = etaS
        self.engineId = engineId
        self.engineName = engineName
        self.usedBackupEngine = usedBackupEngine
        self.durationS = durationS
        self.error = error
    }
}

public struct RecordingErrorDTO: Codable, Equatable, Sendable {
    public let code: String?
    public let message: String?
}

public struct RecordingEnginesPage: Codable, Equatable, Sendable {
    public var ok: Bool?
    public var engines: [RecordingEngineDTO]
    public var defaultEngineId: String?
    public var backupEngineId: String?

    public init(ok: Bool? = nil, engines: [RecordingEngineDTO] = [],
                defaultEngineId: String? = nil, backupEngineId: String? = nil) {
        self.ok = ok
        self.engines = engines
        self.defaultEngineId = defaultEngineId
        self.backupEngineId = backupEngineId
    }
}

public struct RecordingEngineDTO: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String?
    /// wire 键 protocol（Swift 关键字 → 本端名 transport，CodingKey 钉原键）。
    public let transport: String?
    /// 角色徽标（defaultEngineId/backupEngineId 合成的 role 字段，引擎逐项写出）。
    public let role: String?

    enum CodingKeys: String, CodingKey {
        case id, name
        case transport = "protocol"
        case role
    }

    public init(id: String, name: String? = nil, transport: String? = nil, role: String? = nil) {
        self.id = id
        self.name = name
        self.transport = transport
        self.role = role
    }
}

// MARK: - 收藏（GET /api/canvas-favorites）

public struct CanvasFavoritesPage: Codable, Equatable, Sendable {
    public var version: Int64
    public var list: [FavoriteEntryDTO]

    public init(version: Int64 = 0, list: [FavoriteEntryDTO] = []) {
        self.version = version
        self.list = list
    }
}

/// normalizeEntry 三键面（CanvasFavoritesRoutes.scala:64-77）。
public struct FavoriteEntryDTO: Codable, Equatable, Sendable, Identifiable {
    public let path: String
    public let title: String?
    public let savedAt: Int64?

    public var id: String { path }

    public init(path: String, title: String? = nil, savedAt: Int64? = nil) {
        self.path = path
        self.title = title
        self.savedAt = savedAt
    }
}

// MARK: - 项目（GET /api/projects）

public struct ProjectsPage: Codable, Equatable, Sendable {
    public var projects: [ProjectRowDTO]
    public var unmounted: [ProjectRowDTO]?
    public var dataRoot: String?

    public init(projects: [ProjectRowDTO] = [], unmounted: [ProjectRowDTO]? = nil,
                dataRoot: String? = nil) {
        self.projects = projects
        self.unmounted = unmounted
        self.dataRoot = dataRoot
    }
}

/// ProjectsRoutes.scala:204-230 行面子集（渲染键：name/workspace/agentFile/
/// description/createdAt/botNames；origin/device/local 等本批不渲染）。
public struct ProjectRowDTO: Codable, Equatable, Sendable, Identifiable {
    public let id: String?
    public let name: String
    public let workspace: String?
    public let agentFile: String?
    public let description: String?
    public let createdAt: Int64?
    public let botNames: [String]?

    public init(id: String? = nil, name: String, workspace: String? = nil,
                agentFile: String? = nil, description: String? = nil,
                createdAt: Int64? = nil, botNames: [String]? = nil) {
        self.id = id
        self.name = name
        self.workspace = workspace
        self.agentFile = agentFile
        self.description = description
        self.createdAt = createdAt
        self.botNames = botNames
    }
}

// MARK: - 插件（GET /api/plugins）

public struct PluginsPage: Codable, Equatable, Sendable {
    public var plugins: [PluginManifestDTO]
    public var rejected: [PluginRejectedDTO]
    public var viewerPrefs: ViewerPrefsDTO?

    public struct ViewerPrefsDTO: Codable, Equatable, Sendable {
        public var openWith: [String]?

        public init(openWith: [String]? = nil) { self.openWith = openWith }

        enum CodingKeys: String, CodingKey { case openWith }

        /// 引擎 openWith 实形 = 字典（viewer→target，B-9 E2E 实证）；宽容双收：
        /// 字典取键序为展示串列，数组原样（旧读数形）。
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            if let dict = try? c.decodeIfPresent([String: String].self, forKey: .openWith) {
                openWith = dict.keys.sorted()
            } else {
                openWith = try c.decodeIfPresent([String].self, forKey: .openWith)
            }
        }
    }

    public init(plugins: [PluginManifestDTO] = [], rejected: [PluginRejectedDTO] = [],
                viewerPrefs: ViewerPrefsDTO? = nil) {
        self.plugins = plugins
        self.rejected = rejected
        self.viewerPrefs = viewerPrefs
    }
}

/// approvalManifest 32 键面（PluginRegistry.scala:398-490）的渲染面子集：
/// name/version/description/builtin/type/kind/author/scope/blocked/dispatch/skills。
/// 其余键（trust/viewers/mcpServers/engines/flags…）本批不渲染，忽略不炸。
public struct PluginManifestDTO: Codable, Equatable, Sendable, Identifiable {
    public let name: String
    public let version: String?
    public let description: String?
    public let builtin: Bool?
    public let type: String?
    public let kind: String?
    public let author: String?
    public let scope: String?
    public let blocked: Bool?
    public let dispatch: DispatchDTO?
    public let skills: [SkillDTO]?

    public var id: String { name }
    /// 派发态（web .plugins-state-pill：enabled=true = 启用）。
    public var enabled: Bool { dispatch?.enabled ?? false }

    public struct DispatchDTO: Codable, Equatable, Sendable {
        public let enabled: Bool?
        public let authorEnabled: Bool?
        public let transitionActive: Bool?
        public let reason: String?
    }

    public struct SkillDTO: Codable, Equatable, Sendable {
        public let id: String?
        public let description: String?
        public let preview: String?
    }

    public init(name: String, version: String? = nil, description: String? = nil,
                builtin: Bool? = nil, type: String? = nil, kind: String? = nil,
                author: String? = nil, scope: String? = nil, blocked: Bool? = nil,
                dispatch: DispatchDTO? = nil, skills: [SkillDTO]? = nil) {
        self.name = name
        self.version = version
        self.description = description
        self.builtin = builtin
        self.type = type
        self.kind = kind
        self.author = author
        self.scope = scope
        self.blocked = blocked
        self.dispatch = dispatch
        self.skills = skills
    }

    enum CodingKeys: String, CodingKey {
        case name, version, description, builtin, type, kind, author, scope, blocked, dispatch, skills
    }

    /// 引擎 kind 实形 = 数组（如 ["plugin"]——B-9 E2E 实证）；宽容双收：数组 join
    /// 成展示串，字符串原样（旧读数形）。
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        version = try c.decodeIfPresent(String.self, forKey: .version)
        description = try c.decodeIfPresent(String.self, forKey: .description)
        builtin = try c.decodeIfPresent(Bool.self, forKey: .builtin)
        type = try c.decodeIfPresent(String.self, forKey: .type)
        if let arr = try? c.decodeIfPresent([String].self, forKey: .kind) {
            kind = arr.joined(separator: ",") // SE-0230：try? 已拍平，arr 非可选
        } else {
            kind = try c.decodeIfPresent(String.self, forKey: .kind)
        }
        author = try c.decodeIfPresent(String.self, forKey: .author)
        scope = try c.decodeIfPresent(String.self, forKey: .scope)
        blocked = try c.decodeIfPresent(Bool.self, forKey: .blocked)
        dispatch = try c.decodeIfPresent(DispatchDTO.self, forKey: .dispatch)
        skills = try c.decodeIfPresent([SkillDTO].self, forKey: .skills)
    }
}

public struct PluginRejectedDTO: Codable, Equatable, Sendable {
    public let name: String?
    public let reason: String?
}

// MARK: - 用量（GET /api/usage/aggregate）

/// UsageAggregate wire 镜像（UsageRecordStore.scala:112-123 deriveEncoder）。
public struct UsageAggregate: Codable, Equatable, Sendable {
    public var totalInput: Int64?
    public var totalOutput: Int64?
    public var totalCacheRead: Int64?
    public var totalCacheWrite: Int64?
    public var count: Int64?
    public var costEquivalent: Double?
    public var buckets: [UsageBucketDTO]

    public init(totalInput: Int64? = nil, totalOutput: Int64? = nil,
                totalCacheRead: Int64? = nil, totalCacheWrite: Int64? = nil,
                count: Int64? = nil, costEquivalent: Double? = nil,
                buckets: [UsageBucketDTO] = []) {
        self.totalInput = totalInput
        self.totalOutput = totalOutput
        self.totalCacheRead = totalCacheRead
        self.totalCacheWrite = totalCacheWrite
        self.count = count
        self.costEquivalent = costEquivalent
        self.buckets = buckets
    }
}

/// UsageBucket wire 镜像（UsageRecordStore.scala:79-96；dim=day key = "YYYY-MM-DD"
/// JVM 本地时区）。B-13 ②：下钻表消费的补充字段（UsageRecordStore.scala:132-140
/// 同名镜像）——cacheWriteReported=false 时缓存写列显示「未上报」而非 0，
/// estimatedCount>0 出「估算」徽记，reasoningTokens 缺席 = 未上报。
public struct UsageBucketDTO: Codable, Equatable, Sendable {
    public var key: String
    public var count: Int64?
    public var inputTokens: Int64?
    public var outputTokens: Int64?
    public var cacheReadTokens: Int64?
    public var cacheWriteTokens: Int64?
    public var costEquivalent: Double?
    public var cacheWriteReported: Bool?
    public var estimatedCount: Int64?
    public var estimatedInputTokens: Int64?
    public var estimatedOutputTokens: Int64?
    public var reasoningTokens: Int64?

    public init(key: String, count: Int64? = nil, inputTokens: Int64? = nil,
                outputTokens: Int64? = nil, cacheReadTokens: Int64? = nil,
                cacheWriteTokens: Int64? = nil, costEquivalent: Double? = nil,
                cacheWriteReported: Bool? = nil, estimatedCount: Int64? = nil,
                estimatedInputTokens: Int64? = nil, estimatedOutputTokens: Int64? = nil,
                reasoningTokens: Int64? = nil) {
        self.key = key
        self.count = count
        self.inputTokens = inputTokens
        self.outputTokens = outputTokens
        self.cacheReadTokens = cacheReadTokens
        self.cacheWriteTokens = cacheWriteTokens
        self.costEquivalent = costEquivalent
        self.cacheWriteReported = cacheWriteReported
        self.estimatedCount = estimatedCount
        self.estimatedInputTokens = estimatedInputTokens
        self.estimatedOutputTokens = estimatedOutputTokens
        self.reasoningTokens = reasoningTokens
    }
}

// MARK: - 录音导入/直录 wire 面（B-11 ①b；对齐锚点：
//   UploadRoutes.scala:25/:373  POST /api/uploads/single?sessionId=recordings
//     → {ok?, resourceKey, name, size, sha256}（web recordingApi.js:298-330 同源）；
//   RecordingRoutes.scala:329/:923+  POST /api/recordings/import
//     {path,title?,projectId?,sourceUrl?,engineId?,hotwords?} → 202 {ok, recording:asSummary}
//     （无引擎 503 ENGINE_NOT_CONFIGURED；本地路径越界/缺文件 404 UPLOAD_NOT_FOUND）；
//   RecordingRoutes.scala:181-313  直录草稿域：
//     POST  /recordings/captures {mimeType,sampleRate,channels} → {ok,captureId,createdAtMs}
//           （16-bit mono PCM only：8k≤sampleRate≤48k，channels=1，缺省 16000/1）；
//     PUT   /recordings/captures/{id}/chunks/{seq}（裸 PCM16 octet-stream，≤1MB/块）
//           → 200 分块回执；
//     POST  /recordings/captures/{id}/finalize → 202 {ok,recordingId,recording:asSummary}
//           （引擎缺席 503 ENGINE_NOT_CONFIGURED）；
//     DELETE /recordings/captures/{id} → {ok,captureId}；
//   RecordingRoutes.scala:355-448  行操作：PATCH /recordings/{id} {title} /
//     POST /recordings/{id}/retry {engineId?} / DELETE /recordings/{id}。
// 鉴权面注意（B-11 ①a 结论）：recordings/uploads 全域是**属主面**
// （OwnerAccess.principal != Unknown，RecordingRoutes.scala:54-61）——文件令牌
// 无账号绑定的根上一律 403 AUTH_REQUIRED（诚实错误态上屏，不做假成功）。

/// `POST /api/uploads/single` 应答（UploadRoutes.scala:373 键面；web
/// recordingApi.js:318-323 消费 resourceKey/name/size/sha256 四键）。
public struct UploadSingleResponse: Codable, Equatable, Sendable {
    public var ok: Bool?
    public var resourceKey: String?
    public var name: String?
    public var size: Int64?
    public var sha256: String?

    public init(ok: Bool? = nil, resourceKey: String? = nil, name: String? = nil,
                size: Int64? = nil, sha256: String? = nil) {
        self.ok = ok
        self.resourceKey = resourceKey
        self.name = name
        self.size = size
        self.sha256 = sha256
    }
}

/// `POST /api/recordings/import`（202）与行操作（retry/rename）应答：
/// {ok, recording:asSummary}（import/retry 尾部同形；rename 走 PATCH 返回更新行）。
public struct RecordingImportResponse: Codable, Equatable, Sendable {
    public var ok: Bool?
    public var recording: RecordingRowDTO?

    public init(ok: Bool? = nil, recording: RecordingRowDTO? = nil) {
        self.ok = ok
        self.recording = recording
    }
}

/// `POST /api/recordings/captures` 应答（RecordingRoutes.scala:229 键面）。
public struct CaptureCreatedResponse: Codable, Equatable, Sendable {
    public var ok: Bool?
    public var captureId: String?
    public var createdAtMs: Int64?

    public init(ok: Bool? = nil, captureId: String? = nil, createdAtMs: Int64? = nil) {
        self.ok = ok
        self.captureId = captureId
        self.createdAtMs = createdAtMs
    }
}

/// `POST /api/recordings/captures/{id}/finalize`（202）应答
/// （RecordingRoutes.scala:1129-1134 键面）。
public struct CaptureFinalizeResponse: Codable, Equatable, Sendable {
    public var ok: Bool?
    public var recordingId: String?
    public var recording: RecordingRowDTO?

    public init(ok: Bool? = nil, recordingId: String? = nil, recording: RecordingRowDTO? = nil) {
        self.ok = ok
        self.recordingId = recordingId
        self.recording = recording
    }
}

/// `PUT /api/recordings/captures/{id}/chunks/{seq}` 分块回执（引擎写
/// RecordingCaptureStore.putChunk 结果对象——本端只认 ok 面其它键忽略）。
/// 文件作用域类型（嵌协议扩展内派生 Equatable 会炸「protocol is broken」）。
public struct CaptureChunkAck: Codable, Equatable, Sendable {
    public var ok: Bool?

    public init(ok: Bool? = nil) { self.ok = ok }
}

// MARK: - 契约面（协议扩展默认 = 未接：既有测试桩零改动；URLSessionEngineAPI 全量覆写）

extension EngineAPI {
    /// `POST /api/sessions/{id}/read`（打开会话已读回执；应答 {ok,sessionId,hasUnread:false}）。
    public func markSessionRead(sessionId: String) async throws {
        throw EngineAPIError.invalidURL
    }
    public func friends() async throws -> FriendsPage { throw EngineAPIError.invalidURL }
    public func groupInvites() async throws -> GroupInvitesPage { throw EngineAPIError.invalidURL }
    public func recordings() async throws -> RecordingsPage { throw EngineAPIError.invalidURL }
    public func recordingEngines() async throws -> RecordingEnginesPage { throw EngineAPIError.invalidURL }
    public func canvasFavorites() async throws -> CanvasFavoritesPage { throw EngineAPIError.invalidURL }
    public func projects() async throws -> ProjectsPage { throw EngineAPIError.invalidURL }
    public func plugins() async throws -> PluginsPage { throw EngineAPIError.invalidURL }
    /// `dim` ∈ provider|model|provider_model|agent|category|hour|day（缺席 = 仅合计）；
    /// provider/model/agent = 精确匹配过滤（B-12 ③ 维度筛选，缺席 = 不过滤）。
    public func usageAggregate(dim: String?, fromMs: Int64?, toMs: Int64?,
                               provider: String?, model: String?, agent: String?) async throws -> UsageAggregate {
        throw EngineAPIError.invalidURL
    }

    // MARK: B-11 ①b 录音导入/直录 wire 面（默认 = 未接；URLSessionEngineAPI 全量覆写）

    /// `POST /api/uploads/single?sessionId=recordings`（裸文件体上传，非 multipart）。
    public func uploadRecordingAudio(name: String, mime: String, data: Data) async throws -> UploadSingleResponse {
        throw EngineAPIError.invalidURL
    }
    /// `POST /api/recordings/import`（202 异步转写；path = 上传腿 resourceKey）。
    public func importRecording(path: String, title: String?, projectId: String?,
                                sourceUrl: String?, engineId: String?,
                                hotwords: [String]?) async throws -> RecordingImportResponse {
        throw EngineAPIError.invalidURL
    }
    /// `POST /api/recordings/captures`（直录草稿创建；16-bit mono PCM）。
    public func createCapture(sampleRate: Int, channels: Int, mimeType: String) async throws -> CaptureCreatedResponse {
        throw EngineAPIError.invalidURL
    }
    /// `PUT /api/recordings/captures/{id}/chunks/{seq}`（裸 PCM16 块，seq 连续幂等）。
    public func putCaptureChunk(captureId: String, seq: Int, data: Data) async throws -> CaptureChunkAck {
        throw EngineAPIError.invalidURL
    }
    /// `POST /api/recordings/captures/{id}/finalize`（202：拼 WAV 建录音入转写）。
    public func finalizeCapture(captureId: String, title: String?) async throws -> CaptureFinalizeResponse {
        throw EngineAPIError.invalidURL
    }
    /// `DELETE /api/recordings/captures/{id}`（丢弃草稿）。
    public func discardCapture(captureId: String) async throws {
        throw EngineAPIError.invalidURL
    }
    /// `DELETE /api/recordings/{id}`。
    public func deleteRecording(id: String) async throws {
        throw EngineAPIError.invalidURL
    }
    /// `POST /api/recordings/{id}/retry`（失败重试转写；engineId 缺省用默认引擎）。
    public func retryRecording(id: String, engineId: String?) async throws -> RecordingImportResponse {
        throw EngineAPIError.invalidURL
    }
    /// `PATCH /api/recordings/{id}`（改名 {title}）。
    public func renameRecording(id: String, title: String) async throws -> RecordingImportResponse {
        throw EngineAPIError.invalidURL
    }
}

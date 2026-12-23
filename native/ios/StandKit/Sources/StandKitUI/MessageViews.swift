// 消息渲染视图集（B-3）：user / ai / tool / ask / askUser / agent / askPermission /
// system / mcpCard 子集 + 未知类型占位（加宽纪律：新类型落 .unknown 占位不炸）。
// 视图只渲染与输入（契约①）：内容解析走 Core 的 MessageContent.parse，附件字节走
// AttachmentStore（磁盘缓存优先）。渲染参照面 = web chat.js 行族（messageRow.js 统一
// 行装配）：user 气泡 + 独立媒体行、ai markdown + 时长/型号脚注、工具卡默认折叠单行、
// ask 卡问/答面、askUser 选项卡（只读渲染；作答入口后续批次接）。

import SwiftUI
import StandKitCore

// MARK: - 行分发

public struct MessageRowView: View {
    let message: MirroredMessage
    /// askUser 卡的已答面：requestId → 作答文本（user 行 answerOf 扫描，模型层供给）。
    let resolvedAsks: [String: String]
    let attachments: AttachmentStore?
    /// 撤回动作（user 行长按/右键 → model.recallLastUserMessage）。
    var onRecall: (() -> Void)? = nil
    /// askUser 卡作答动作（B-4 作答通道：requestId + 逐题 answers；nil = 只读形态）。
    var onAskAnswer: ((String, [String]) -> Void)? = nil
    /// askUser 作答在飞（requestId 集合；卡面提交按钮态 + 防双击）。
    var isSubmittingAsks: Set<String> = []
    /// B-10 过程行折叠：true = 折叠态（web .nf-tucked：不渲染，零占位）。
    var tucked: Bool = false
    /// B-10 计划渲染：aiText 子行走此渲染时思考已拆成独立子行——正文行不再内嵌思考。
    var omitThinking: Bool = false

    public init(message: MirroredMessage, resolvedAsks: [String: String] = [:],
                attachments: AttachmentStore? = nil, onRecall: (() -> Void)? = nil,
                onAskAnswer: ((String, [String]) -> Void)? = nil,
                isSubmittingAsks: Set<String> = [], tucked: Bool = false,
                omitThinking: Bool = false) {
        self.message = message
        self.resolvedAsks = resolvedAsks
        self.attachments = attachments
        self.onRecall = onRecall
        self.onAskAnswer = onAskAnswer
        self.isSubmittingAsks = isSubmittingAsks
        self.tucked = tucked
        self.omitThinking = omitThinking
    }

    public var body: some View {
        Group {
            if tucked {
                // 折叠态：零渲染（行序不动，仅可见面消失——web .nf-tucked 同语义）。
                Color.clear.frame(height: 0)
            } else if message.recalled {
                RecalledRow()
            } else {
                contentBody
            }
        }
    }

    @ViewBuilder
    private var contentBody: some View {
        switch MessageContent.parse(rawJSON: message.rawJSON,
                                    fallbackType: message.type,
                                    fallbackText: message.text) {
        case let .user(text, atts, quote, injected, source, header):
            UserBubbleView(text: text, attachments: atts, quote: quote, injected: injected,
                           source: source, header: header,
                           attachmentStore: attachments, sessionId: message.sessionId,
                           timestampMs: message.timestampMs, onRecall: onRecall)
        case let .ai(text, model, durationMs, thinking):
            AiMessageView(text: text, model: model, durationMs: durationMs,
                          thinking: omitThinking ? nil : thinking,
                          timestampMs: message.timestampMs)
        case let .tool(label, summary, content, isError, input):
            ToolCardView(label: label, summary: summary, content: content, isError: isError, input: input)
        case let .ask(question, answer, model, durationMs):
            AskRowView(question: question, answer: answer, model: model, durationMs: durationMs,
                       timestampMs: message.timestampMs)
        case let .askUser(requestId, items):
            AskUserCardView(requestId: requestId, items: items,
                            resolvedAnswer: requestId.flatMap { resolvedAsks[$0] },
                            isSubmitting: requestId.map { isSubmittingAsks.contains($0) } ?? false,
                            onAnswer: requestId.flatMap { rid in
                                onAskAnswer.map { answer in { answers in answer(rid, answers) } }
                            })
        case let .agent(agentId, text):
            AgentRowView(agentId: agentId, text: text, timestampMs: message.timestampMs)
        case let .askPermission(toolName, summary, input):
            AskPermissionRowView(toolName: toolName, summary: summary, input: input)
        case .system(let content):
            SystemRowView(content: content)
        case let .mcpCard(toolName, status, isError, resultSummary):
            McpCardRowView(toolName: toolName, status: status, isError: isError, resultSummary: resultSummary)
        case let .unknown(type, text):
            UnknownRowView(type: type, text: text)
        }
    }
}

// MARK: - 公共小件

/// 作者徽章（web 行族头槽参照：圆形首字标）。
struct AuthorBadge: View {
    let text: String
    let color: Color

    var body: some View {
        ZStack {
            Circle().fill(color.opacity(0.16))
            Text(text)
                .font(.system(size: 12, weight: .semibold, design: .rounded))
                .foregroundStyle(color)
        }
        .frame(width: 30, height: 30)
    }
}

enum MessageTime {
    static let relative: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .abbreviated
        return f
    }()

    static func label(_ ms: Int64) -> String {
        guard ms > 0 else { return "" }
        return relative.string(for: Date(timeIntervalSince1970: TimeInterval(ms) / 1000)) ?? ""
    }
}

/// 时长格式（web durationBadges 参照：5s / 1m 33s）。
func formatDuration(_ ms: Int64) -> String? {
    guard ms > 0 else { return nil }
    let s = ms / 1000
    if s < 60 { return "\(s)s" }
    return "\(s / 60)m \(s % 60)s"
}

// MARK: - user 气泡

/// 泡宽基准（返工轮：web .bubble max-width 80% / AI 100% / 工具卡 85% 的容器
/// 百分比制——容器宽由消息列 GeometryReader 经 bubbleContainerWidth 注入；
/// 缺席环境 = 旧固定档 desktop 520 / iOS 300 兜底）。
private var defaultBubbleCap: CGFloat {
    #if os(macOS)
    520
    #else
    300
    #endif
}

/// user 泡形（web .bubble.user：radius card-lg 16，右下角收 badge 4 = 尾向）。
/// 返工轮：返回具体类型（some Shape 会抹掉 InsettableShape——strokeBorder 不可达）。
private func userBubbleShape() -> UnevenRoundedRectangle {
    UnevenRoundedRectangle(topLeadingRadius: DS.radius(named: "cardLg"),
                           bottomLeadingRadius: DS.radius(named: "cardLg"),
                           bottomTrailingRadius: DS.radius(named: "badge"),
                           topTrailingRadius: DS.radius(named: "cardLg"))
}

/// AI 泡形（web .bubble.ai：radius 16，左下尾角 4——返工轮逐项对齐 chat.css:2144）。
private func aiBubbleShape() -> UnevenRoundedRectangle {
    UnevenRoundedRectangle(topLeadingRadius: DS.radius(named: "cardLg"),
                           bottomLeadingRadius: DS.radius(named: "badge"),
                           bottomTrailingRadius: DS.radius(named: "cardLg"),
                           topTrailingRadius: DS.radius(named: "cardLg"))
}

/// 注入泡形（web .bubble.injected：radius 16 + 右下尾角 4）。
private func injectedBubbleShape() -> UnevenRoundedRectangle {
    UnevenRoundedRectangle(topLeadingRadius: DS.radius(named: "cardLg"),
                           bottomLeadingRadius: DS.radius(named: "cardLg"),
                           bottomTrailingRadius: DS.radius(named: "badge"),
                           topTrailingRadius: DS.radius(named: "cardLg"))
}

/// 泡内距（web --ds-bubble-pad: 10px 14px）。
private let bubblePadX: CGFloat = DS.space(named: "s3") + 2   // 14 = 4px 栅格外既有值档
private let bubblePadY: CGFloat = DS.space(named: "inline")   // 10

struct UserBubbleView: View {
    let text: String
    let attachments: [ParsedAttachment]
    let quote: ParsedQuote?
    let injected: Bool
    let source: String?
    let header: String?
    let attachmentStore: AttachmentStore?
    let sessionId: String
    let timestampMs: Int64
    var onRecall: (() -> Void)? = nil

    @Environment(\.bubbleContainerWidth) private var containerWidth

    var body: some View {
        Group {
            if injected {
                // 注入行（web .bubble.injected：sapphire 12% 泡，来源标签 sapphire 85%）。
                InjectedBubbleView(source: source, header: header, quote: quote, text: text)
            } else {
                // user 文本泡（web .bubble.user：绿底右贴 + 底右小角；无时间戳/meta，
                // 媒体/文件独立行；max-width 80% 容器宽）。
                HStack(alignment: .bottom) {
                    Spacer(minLength: 0)
                    VStack(alignment: .trailing, spacing: DS.space(named: "small")) {
                        if let quote {
                            QuoteBlock(quote: quote)
                        }
                        if !text.isEmpty {
                            Text(text)
                                .font(DS.font(named: "bubble"))
                                .foregroundStyle(DS.bubbleUserInk)
                                .textSelection(.enabled)
                                .padding(.horizontal, bubblePadX)
                                .padding(.vertical, bubblePadY)
                                .background(DS.bubbleUser, in: userBubbleShape())
                                .frame(maxWidth: (containerWidth ?? defaultBubbleCap) * 0.8,
                                       alignment: .trailing)
                        }
                        if !attachments.isEmpty {
                            attachmentRow
                        }
                    }
                }
            }
        }
        .padding(.vertical, 2)
        .contextMenu {
            if !injected {
                Button {
                    onRecall?()
                } label: {
                    Label("撤回最后一条消息", systemImage: "arrow.uturn.backward")
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(text.isEmpty ? "用户消息" : "用户消息：\(text)")
    }

    @ViewBuilder
    private var attachmentRow: some View {
        let images = attachments.filter(\.isImage)
        let files = attachments.filter { !$0.isImage }
        VStack(alignment: .leading, spacing: 6) {
            if !images.isEmpty {
                // 媒体独立行（web 参照 buildUserMediaRow：附件离开气泡成卡）。
                HStack(spacing: 6) {
                    ForEach(Array(images.prefix(4).enumerated()), id: \.offset) { _, att in
                        AttachmentThumbView(att: att, store: attachmentStore, sessionId: sessionId)
                    }
                    if images.count > 4 {
                        Text("+\(images.count - 4)")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            ForEach(Array(files.prefix(3).enumerated()), id: \.offset) { _, att in
                FileChipView(att: att)
            }
            if files.count > 3 {
                Text("文件 ×\(files.count)")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

struct QuoteBlock: View {
    let quote: ParsedQuote

    var body: some View {
        HStack(alignment: .top, spacing: DS.space(named: "small")) {
            RoundedRectangle(cornerRadius: 1.5)
                .fill(DS.accent.opacity(0.5))
                .frame(width: 3)
            VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                if let name = quote.senderName {
                    Text(name)
                        .font(DS.font(named: "meta").weight(.semibold))
                        .foregroundStyle(DS.frameTextMuted)
                }
                Text(quote.excerpt)
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(DS.frameTextMuted)
                    .lineLimit(2)
            }
        }
        .padding(DS.space(named: "small"))
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: DS.radius(named: "chip")))
    }
}

/// 图片缩略（64×64 圆角；磁盘缓存优先，在线拉取后落缓存离线可读）。
struct AttachmentThumbView: View {
    let att: ParsedAttachment
    let store: AttachmentStore?
    let sessionId: String

    var body: some View {
        Group {
            if let path = att.path, let image = store?.image(
                enginePath: path,
                key: AttachmentCache.key(sha256: nil, cid: nil, enginePath: path),
                sessionId: sessionId) {
                image.platformImage
                    .resizable()
                    .scaledToFill()
                    .frame(width: 64, height: 64)
                    .clipShape(RoundedRectangle(cornerRadius: DS.radius(named: "input")))
            } else {
                ZStack {
                    RoundedRectangle(cornerRadius: DS.radius(named: "input"))
                        .fill(Color.secondary.opacity(0.12))
                    Image(systemName: "photo")
                        .foregroundStyle(Color.secondary)
                }
                .frame(width: 64, height: 64)
            }
        }
        .accessibilityLabel("图片附件：\(att.name)")
    }
}

struct FileChipView: View {
    let att: ParsedAttachment

    var body: some View {
        HStack(spacing: DS.space(named: "s1")) {
            Image(systemName: "paperclip")
                .font(DS.font(named: "meta"))
            Text(att.name)
                .font(DS.font(named: "hint"))
                .lineLimit(1)
        }
        .foregroundStyle(DS.frameTextMuted)
        .padding(.horizontal, DS.space(named: "s2"))
        .padding(.vertical, DS.space(named: "s1"))
        .background(Color.secondary.opacity(0.1), in: Capsule())
    }
}

// MARK: - 注入泡（web .bubble.injected 共享实现）

/// 注入行（web .bubble.injected：sapphire 12% 底、radius 16 + 右下尾角 4、
/// 来源标签 sapphire 85%、正文 12；无头像徽章、无时间戳——chat.css:1695-1736）。
struct InjectedBubbleView: View {
    let source: String?
    let header: String?
    let quote: ParsedQuote?
    let text: String

    @Environment(\.bubbleContainerWidth) private var containerWidth

    var body: some View {
        VStack(alignment: .leading, spacing: DS.space(named: "small")) {
            Text("注入 · \(source ?? "system")")
                .font(DS.font(named: "hint").weight(.semibold))
                .foregroundStyle(DS.injected.opacity(0.85))
            if let header, !header.isEmpty {
                Text(header)
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(DS.frameTextMuted)
                    .lineLimit(2)
            }
            if let quote {
                QuoteBlock(quote: quote)
            }
            if !text.isEmpty {
                Text(text)
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(DS.text)
                    .textSelection(.enabled)
            }
        }
        .padding(.horizontal, bubblePadX)
        .padding(.vertical, bubblePadY)
        .background(DS.injectedBg, in: injectedBubbleShape())
        .frame(maxWidth: (containerWidth ?? defaultBubbleCap) * 0.85, alignment: .leading)
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("注入消息：\(text)")
    }
}

// MARK: - ai 消息

struct AiMessageView: View {
    let text: String
    let model: String?
    let durationMs: Int64?
    let thinking: String?
    let timestampMs: Int64
    /// 流式在飞（live 轮）：渲染尾随光标。
    var isStreaming: Bool = false
    /// 复制钮轻确认（点击后 ✓ 1.2s；B-10）。
    @State private var copyFlash = false

    @Environment(\.bubbleContainerWidth) private var containerWidth

    var body: some View {
        VStack(alignment: .leading, spacing: DS.space(named: "s1")) {
            if let thinking, !thinking.isEmpty {
                ThinkingRow(thinking: thinking)
            }
            if !text.isEmpty {
                // AI 泡（web .bubble.ai：surface 底 + 1px 发丝描边 + 柔影，左下尾角 4，
                // max-width 100%；无作者头像/徽章——chat.css:2141-2150）。
                MarkdownBlocksView(markdown: text, showCaret: isStreaming)
                    .textSelection(.enabled)
                    .padding(.horizontal, bubblePadX)
                    .padding(.vertical, bubblePadY)
                    .background(DS.bubbleAi, in: aiBubbleShape())
                    .overlay(aiBubbleShape().strokeBorder(DS.aiBubbleStroke, lineWidth: 1))
                    .shadow(color: .black.opacity(0.05), radius: 2, x: 0, y: 1)
                    .frame(maxWidth: containerWidth ?? defaultBubbleCap, alignment: .leading)
            } else if isStreaming {
                HStack(spacing: DS.space(named: "small")) {
                    ProgressView().controlSize(.small)
                    Text("正在生成…")
                        .font(DS.font(named: "body"))
                        .foregroundStyle(DS.frameTextMuted)
                }
            }
            footer
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("AI 消息：\(text)")
    }

    /// meta 行（web .duration-badge：surface 底 radius 6 + 细环，时间 mono 11 淡档
    /// + 型号/时长 + 复制钮——chat.css:2583-2614 + messageFooter v1.2 统一底座
    /// 「time + copy」：复制 = 消息正文，剪贴板写后轻确认）。B-10 复制钮落此。
    @ViewBuilder
    private var footer: some View {
        let hasAny = timestampMs > 0 || model != nil || (durationMs ?? 0) > 0
        if hasAny {
            HStack(spacing: DS.space(named: "s2")) {
                if timestampMs > 0 {
                    Text(MessageTime.label(timestampMs))
                        .font(.system(size: 11, design: .monospaced))
                        .monospacedDigit()
                }
                if let model, !model.isEmpty {
                    Text(model)
                        .font(.system(size: 11, design: .monospaced))
                        .lineLimit(1)
                }
                if let d = durationMs.flatMap(formatDuration) {
                    Text(d)
                        .font(.system(size: 11, design: .monospaced))
                }
                if !text.isEmpty {
                    // 复制钮（web messageFooter copy span 同位；正文 = 本行全文）。
                    Button {
                        Pasteboard.copy(text)
                        copyFlash = true
                        Task {
                            try? await Task.sleep(nanoseconds: 1_200_000_000)
                            copyFlash = false
                        }
                    } label: {
                        Image(systemName: copyFlash ? "checkmark" : "doc.on.doc")
                            .font(.system(size: 10))
                            .foregroundStyle(copyFlash ? DS.statusSuccess : DS.frameTextMuted)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("复制回复内容")
                    .accessibilityHint("把这条回复的正文复制到剪贴板")
                    .help("复制正文")
                }
            }
            .foregroundStyle(DS.frameTextMuted)
            .opacity(0.8)
            .padding(.leading, DS.space(named: "small"))
            .padding(.trailing, DS.space(named: "s2"))
            .padding(.vertical, 2)
            .background(DS.surface, in: RoundedRectangle(cornerRadius: DS.radius(named: "chip")))
            .overlay(
                RoundedRectangle(cornerRadius: DS.radius(named: "chip"))
                    .strokeBorder(DS.aiBubbleStroke, lineWidth: 1))
            .padding(.top, DS.space(named: "s1"))
        }
    }
}

/// 剪贴板写单点（macOS NSPasteboard / iOS UIPasteboard；B-10 复制钮 + 摘要行复制共用）。
enum Pasteboard {
    static func copy(_ text: String) {
        #if canImport(AppKit)
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(text, forType: .string)
        #elseif canImport(UIKit)
        UIPasteboard.general.string = text
        #endif
    }
}

/// 思考行（web .turn-header 参照：radius 6、pad 4/12、12·500 dim、opacity .9、
/// max-width 85%——chat.css:4090-4128；折叠分组面未接，登记仍差）。
struct ThinkingRow: View {
    let thinking: String

    @Environment(\.bubbleContainerWidth) private var containerWidth

    var body: some View {
        Text(thinking)
            .font(DS.font(named: "hint").weight(.medium))
            .foregroundStyle(DS.textDim)
            .lineLimit(5)
            .padding(.horizontal, DS.space(named: "s3"))
            .padding(.vertical, DS.space(named: "s1"))
            .background(DS.etchedBg, in: RoundedRectangle(cornerRadius: DS.radius(named: "chip")))
            .frame(maxWidth: (containerWidth ?? defaultBubbleCap) * 0.85, alignment: .leading)
            .opacity(0.9)
    }
}

/// markdown 块序列 → SwiftUI（子集面）。
struct MarkdownBlocksView: View {
    let markdown: String
    var showCaret: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: DS.space(named: "s2")) {
            ForEach(Array(MarkdownLite.parse(markdown).enumerated()), id: \.offset) { _, block in
                blockView(block)
            }
            if showCaret {
                Text("▍")
                    .font(DS.font(named: "bubble").weight(.semibold))
                    .foregroundStyle(DS.accent)
                    .opacity(0.85)
            }
        }
    }

    @ViewBuilder
    private func blockView(_ block: MDBlock) -> some View {
        switch block {
        case let .heading(level, spans):
            Text(AttributedString(spans))
                .font(headingFont(level).weight(.semibold))
        case let .paragraph(spans):
            Text(AttributedString(spans))
                .font(DS.font(named: "bubble"))
        case let .codeFence(_, code):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.system(size: 12, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(DS.space(named: "s2"))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: DS.radius(named: "input")))
        case let .listItem(marker, indent, spans):
            HStack(alignment: .firstTextBaseline, spacing: DS.space(named: "small")) {
                Text(marker)
                    .font(DS.font(named: "bubble"))
                    .foregroundStyle(DS.frameTextMuted)
                Text(AttributedString(spans))
                    .font(DS.font(named: "bubble"))
            }
            .padding(.leading, CGFloat(indent) * 16)
        case let .blockquote(spans):
            HStack(alignment: .top, spacing: DS.space(named: "small")) {
                RoundedRectangle(cornerRadius: 1.5)
                    .fill(DS.accent.opacity(0.5))
                    .frame(width: 3)
                Text(AttributedString(spans))
                    .font(DS.font(named: "bubble"))
                    .foregroundStyle(DS.frameTextMuted)
            }
        case .divider:
            Divider()
        }
    }

    private func headingFont(_ level: Int) -> Font {
        // web md 标题阶对账：h1=display 20/600、h2=title 15/600、h3=subtitle 14。
        switch level {
        case 1: return DS.font(named: "display")
        case 2: return DS.font(named: "title")
        case 3: return DS.font(named: "subtitle")
        default: return DS.font(named: "body")
        }
    }
}

/// MDSpan → AttributedString（粗/斜/行内码/链接；字阶随泡 = bubble 档，禁 700）。
extension AttributedString {
    init(_ spans: [MDSpan]) {
        var out = AttributedString()
        for span in spans {
            switch span {
            case .text(let s):
                out.append(AttributedString(s))
            case .bold(let inner):
                var part = AttributedString(inner)
                part.font = DS.font(named: "bubble").weight(.semibold)  // web 禁 700 → 600 档
                out.append(part)
            case .italic(let inner):
                var part = AttributedString(inner)
                part.font = DS.font(named: "bubble").italic()
                out.append(part)
            case .code(let s):
                var part = AttributedString(s)
                part.font = .system(size: 13, design: .monospaced)
                part.foregroundColor = DS.accent
                out.append(part)
            case .link(let url, let label):
                var part = AttributedString(label)
                part.link = URL(string: url)
                part.foregroundColor = DS.accent
                out.append(part)
            }
        }
        self = out
    }
}

// MARK: - tool 卡（默认折叠单行；web 参照：默认一行摘要，展开挂全文）

struct ToolCardView: View {
    let label: String
    let summary: String
    let content: String
    let isError: Bool
    let input: String?
    @State private var expanded = false

    @Environment(\.bubbleContainerWidth) private var containerWidth

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.15)) { expanded.toggle() }
            } label: {
                HStack(spacing: DS.space(named: "s1")) {
                    statusIcon
                    VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                        Text(summary.isEmpty ? label : "\(label) — \(summary)")
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundStyle(isError ? DS.statusError : DS.frameTextMuted)
                            .lineLimit(1)
                        if isError {
                            Text("失败")
                                .font(DS.font(named: "meta").weight(.semibold))
                                .foregroundStyle(DS.statusError)
                        }
                    }
                    Spacer(minLength: 0)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .font(.system(size: 10))
                        .foregroundStyle(DS.frameTextDim)
                }
                .padding(.horizontal, DS.space(named: "inline"))
                .padding(.vertical, DS.space(named: "small"))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("工具卡：\(label)\(summary.isEmpty ? "" : "— \(summary)")")
            .accessibilityHint(expanded ? "收起" : "展开全文")

            if expanded {
                VStack(alignment: .leading, spacing: DS.space(named: "small")) {
                    if let input, !input.isEmpty {
                        Text(input)
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(DS.frameTextDim)
                            .lineLimit(6)
                            .padding(DS.space(named: "small"))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(DS.etchedBg, in: RoundedRectangle(cornerRadius: DS.radius(named: "chip")))
                    }
                    if !content.isEmpty {
                        ScrollView {
                            Text(content)
                                .font(.system(size: 12, design: .monospaced))
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .frame(maxHeight: 320)
                    }
                }
                .padding(.top, DS.space(named: "small"))
                .padding(.horizontal, DS.space(named: "inline"))
                .padding(.bottom, DS.space(named: "small"))
            }
        }
        .background(DS.etchedBg, in: RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous))
        .frame(maxWidth: (containerWidth ?? defaultBubbleCap) * 0.85, alignment: .leading)
        .padding(.vertical, DS.space(named: "hair"))
    }

    @ViewBuilder
    private var statusIcon: some View {
        // 持久行只有终态（isError）；running 态只出现在 live 轮（LiveToolCard 渲染）。
        // 状态色 = web --status-success/error-icon 双档（DS.statusSuccess/statusError）。
        if isError {
            Image(systemName: "xmark.circle.fill")
                .font(.system(size: 12))
                .foregroundStyle(DS.statusError)
        } else {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 12))
                .foregroundStyle(DS.statusSuccess)
        }
    }
}

/// live 在飞工具卡（running 态：spinner + 流式入参；形同 ToolCard 桌面档）。
struct LiveToolCardView: View {
    let card: LiveToolCard
    @State private var expanded = false

    @Environment(\.bubbleContainerWidth) private var containerWidth

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.15)) { expanded.toggle() }
            } label: {
                HStack(spacing: DS.space(named: "s1")) {
                    if card.isRunning {
                        ProgressView().controlSize(.mini)
                    } else if card.isError {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(DS.statusError)
                    } else {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(DS.statusSuccess)
                    }
                    Text(card.summary.isEmpty ? card.label : "\(card.label) — \(card.summary)")
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(card.isError ? DS.statusError : DS.frameTextMuted)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if !card.content.isEmpty {
                        Image(systemName: expanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 10))
                            .foregroundStyle(DS.frameTextDim)
                    }
                }
                .padding(.horizontal, DS.space(named: "inline"))
                .padding(.vertical, DS.space(named: "small"))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if expanded, !card.content.isEmpty {
                ScrollView {
                    Text(card.content)
                        .font(.system(size: 12, design: .monospaced))
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 320)
                .padding(.horizontal, DS.space(named: "inline"))
                .padding(.bottom, DS.space(named: "small"))
            }
        }
        .background(DS.etchedBg, in: RoundedRectangle(cornerRadius: DS.radius(named: "button"), style: .continuous))
        .frame(maxWidth: (containerWidth ?? defaultBubbleCap) * 0.85, alignment: .leading)
        .padding(.vertical, DS.space(named: "hair"))
    }
}

// MARK: - 回合摘要行（B-10 ①：web .turn-header 复刻——chat.css:4436-4506）

/// 段序列折行布局（web 折行契约：段 nowrap、折行只落「·」分隔处，长文不截断——
/// turnGroup.js:221-228 + chat.css:4483-4491）。每段 = 一个 fixedSize 子视图，
/// 分隔符 ' · ' 粘附后段（前段行尾不断开）；宽度不敷时整段换行。
struct SegmentsWrapLayout: Layout {
    var spacing: CGFloat = 0

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, lineHeight: CGFloat = 0
        for sub in subviews {
            let s = sub.sizeThatFits(.unspecified)
            if x > 0, x + s.width > maxWidth {
                y += lineHeight + spacing
                x = 0
                lineHeight = 0
            }
            x += s.width
            lineHeight = max(lineHeight, s.height)
        }
        return CGSize(width: proposal.width ?? x, height: y + lineHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var lineHeight: CGFloat = 0
        for sub in subviews {
            let s = sub.sizeThatFits(.unspecified)
            if x > bounds.minX, x + s.width > bounds.maxX {
                y += lineHeight + spacing
                x = bounds.minX
                lineHeight = 0
            }
            sub.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(s))
            x += s.width
            lineHeight = max(lineHeight, s.height)
        }
    }
}

/// 回合摘要行（web .turn-header：radius chip 6 / pad 4 12 / hint 12·500 / textDim /
/// opacity 0.9（hover 1）/ max-width 85% / margin 2 0；chevron 右向，展开转 90°；
/// 点击整行切换，无动画）。段 = [✻ 字句, 型号, 工具 N 次, 读写 K 文件]。
struct TurnHeaderView: View {
    let header: TurnHeader
    let expanded: Bool
    let onToggle: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: onToggle) {
            HStack(alignment: .center, spacing: DS.space(named: "s1")) {
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(DS.frameTextDim)
                    .rotationEffect(.degrees(expanded ? 90 : 0))
                SegmentsWrapLayout(spacing: 0) {
                    ForEach(Array(header.segments.enumerated()), id: \.offset) { i, seg in
                        Group {
                            if i > 0 {
                                Text(" · ")
                                    .font(DS.font(named: "hint").weight(.medium))
                                    .foregroundStyle(DS.textDim)
                            }
                            Text(seg)
                                .font(DS.font(named: "hint").weight(.medium))
                                .foregroundStyle(DS.textDim)
                                .fixedSize()
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, DS.space(named: "s3"))
            .padding(.vertical, DS.space(named: "s1"))
            .frame(maxWidth: (maxContainerWidth ?? 520) * 0.85, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: DS.radius(named: "chip"), style: .continuous)
                    .fill(hovering ? Color.secondary.opacity(0.06) : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .opacity(hovering ? 1 : 0.9)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("回合摘要：\(header.segments.joined(separator: " · "))")
        .accessibilityHint(expanded ? "收起该回合的过程行" : "展开该回合的过程行")
        .accessibilityAddTraits(.isButton)
    }

    @Environment(\.bubbleContainerWidth) private var maxContainerWidth
}

struct AskRowView: View {
    let question: String
    let answer: String
    let model: String?
    let durationMs: Int64?
    let timestampMs: Int64

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            AuthorBadge(text: "问", color: .indigo)
            VStack(alignment: .leading, spacing: DS.space(named: "s1")) {
                Text(question)
                    .font(DS.font(named: "body").weight(.medium))
                // 作答面（web 参照 option-answer：`-> 答案`）；空答 = 待答。
                if answer.isEmpty {
                    Text("待回答")
                        .font(DS.font(named: "hint"))
                        .foregroundStyle(DS.frameTextMuted)
                } else {
                    Text("→ \(answer)")
                        .font(DS.font(named: "body"))
                        .foregroundStyle(DS.text)
                }
                Text("\(MessageTime.label(timestampMs))\(durationMs.flatMap { formatDuration($0) }.map { " · \($0)" } ?? "")\(model.map { " · \($0)" } ?? "")")
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextMuted)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("提问：\(question)，\(answer.isEmpty ? "待回答" : "回答：\(answer)")")
    }
}

// MARK: - askUser 选项卡（B-4 作答通道：可寻址未答卡 = 交互作答；旧卡/已答/无动作 = 只读）

struct AskUserCardView: View {
    let requestId: String?
    let items: [ParsedAskItem]
    let resolvedAnswer: String?
    /// 作答在飞（提交按钮态）。
    var isSubmitting: Bool = false
    /// 作答动作（answers 逐项 = 逐题作答；nil = 只读形态，B-3 调用方兼容）。
    var onAnswer: (([String]) -> Void)? = nil

    /// 逐题作答面：question → 选中 label（有选项题）或自由文本（无选项题）。
    @State private var drafts: [String: String] = [:]

    /// 交互作答形态：卡可寻址（requestId 在）且未答且有作答动作。
    private var isAnswerable: Bool {
        requestId != nil && resolvedAnswer == nil && onAnswer != nil && !items.isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.space(named: "inline")) {
            ForEach(items) { item in
                VStack(alignment: .leading, spacing: DS.space(named: "small")) {
                    Text(item.question)
                        .font(DS.font(named: "body").weight(.medium))
                    if isAnswerable {
                        answerableItem(item)
                    } else {
                        readOnlyItem(item)
                    }
                }
            }
            resolvedFace
            if isAnswerable {
                submitRow
            }
        }
        .padding(DS.space(named: "inline"))
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: DS.radius(named: "button")))
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("提问卡片")
    }

    // MARK: 作答形态（可寻址未答卡）

    @ViewBuilder
    private func answerableItem(_ item: ParsedAskItem) -> some View {
        if item.options.isEmpty {
            TextField("输入作答…", text: Binding(
                get: { drafts[item.question] ?? "" },
                set: { drafts[item.question] = $0 }))
                .textFieldStyle(.roundedBorder)
                .font(DS.font(named: "body"))
        } else {
            ForEach(item.options) { opt in
                Button {
                    drafts[item.question] = opt.label
                } label: {
                    HStack(spacing: DS.space(named: "s2")) {
                        Image(systemName: drafts[item.question] == opt.label
                            ? "largecircle.fill.circle" : "circle")
                            .font(.system(size: 14))
                            .foregroundStyle(drafts[item.question] == opt.label ? DS.accent : Color.secondary)
                        VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                            Text(opt.label)
                                .font(DS.font(named: "body"))
                            if let detail = opt.detail, !detail.isEmpty {
                                Text(detail)
                                    .font(DS.font(named: "meta"))
                                    .foregroundStyle(DS.frameTextMuted)
                            }
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("选择：\(opt.label)")
            }
        }
    }

    @ViewBuilder
    private func readOnlyItem(_ item: ParsedAskItem) -> some View {
        ForEach(item.options) { opt in
            HStack(spacing: DS.space(named: "s2")) {
                Circle()
                    .strokeBorder(Color.secondary.opacity(0.4), lineWidth: 1.2)
                    .frame(width: 14, height: 14)
                VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                    Text(opt.label)
                        .font(DS.font(named: "body"))
                    if let detail = opt.detail, !detail.isEmpty {
                        Text(detail)
                            .font(DS.font(named: "meta"))
                            .foregroundStyle(DS.frameTextMuted)
                    }
                }
            }
            .foregroundStyle(DS.text)
        }
    }

    /// 提交行：answers 逐项 = items 顺序（空题 = ""，引擎侧 join "\n"）；
    /// 至少一题有着落才可提交；在飞 = 进度态。
    private var submitRow: some View {
        let answers = items.map { drafts[$0.question] ?? "" }
        let hasAny = answers.contains { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return HStack(spacing: 8) {
            Spacer(minLength: 0)
            if isSubmitting {
                ProgressView()
                    .controlSize(.small)
            }
            Button {
                onAnswer?(answers)
            } label: {
                Text("作答")
                    .font(DS.font(named: "btn").weight(.semibold))
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .disabled(!hasAny || isSubmitting)
            .accessibilityLabel("提交作答")
        }
    }

    @ViewBuilder
    private var resolvedFace: some View {
        if let answer = resolvedAnswer {
            Text("→ \(answer)")
                .font(DS.font(named: "body"))
        } else if !isAnswerable {
            Text(requestId == nil ? "待作答（卡不可寻址：旧卡无 requestId）" : "待作答")
                .font(DS.font(named: "meta"))
                .foregroundStyle(DS.frameTextMuted)
        }
    }
}

// MARK: - 次要变体行

struct AgentRowView: View {
    let agentId: String
    let text: String
    let timestampMs: Int64

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            AuthorBadge(text: "AG", color: DS.injected)
            VStack(alignment: .leading, spacing: 2) {
                Text("子代理 · \(agentId)")
                    .font(DS.font(named: "meta").weight(.semibold))
                    .foregroundStyle(DS.injected)
                Text(text)
                    .font(DS.font(named: "body"))
                Text(MessageTime.label(timestampMs))
                    .font(DS.font(named: "meta"))
                    .foregroundStyle(DS.frameTextMuted)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
    }
}

struct AskPermissionRowView: View {
    let toolName: String
    let summary: String
    let input: String?

    var body: some View {
        VStack(alignment: .leading, spacing: DS.space(named: "s1")) {
            HStack(spacing: DS.space(named: "small")) {
                Image(systemName: "lock.shield")
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(DS.statusWarn)
                Text("权限请求 · \(toolName)")
                    .font(DS.font(named: "body").weight(.medium))
            }
            Text(summary)
                .font(DS.font(named: "body"))
            if let input, !input.isEmpty {
                Text(input)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(DS.frameTextMuted)
                    .lineLimit(4)
            }
        }
        .padding(DS.space(named: "s2"))
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DS.statusWarn.opacity(0.08), in: RoundedRectangle(cornerRadius: DS.radius(named: "input")))
        .padding(.vertical, 2)
    }
}

struct SystemRowView: View {
    let content: String

    var body: some View {
        Text(content)
            .font(DS.font(named: "hint"))
            .foregroundStyle(DS.frameTextMuted)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.vertical, DS.space(named: "s1"))
            .accessibilityLabel("系统消息：\(content)")
    }
}

struct McpCardRowView: View {
    let toolName: String
    let status: String
    let isError: Bool
    let resultSummary: String?

    var body: some View {
        VStack(alignment: .leading, spacing: DS.space(named: "s1")) {
            HStack(spacing: DS.space(named: "small")) {
                Image(systemName: "puzzlepiece.extension")
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(isError ? DS.statusError : Color.mint)
                Text("MCP · \(toolName) (\(status))")
                    .font(DS.font(named: "body").weight(.medium))
            }
            if let resultSummary, !resultSummary.isEmpty {
                Text(resultSummary)
                    .font(DS.font(named: "hint"))
                    .foregroundStyle(DS.frameTextMuted)
                    .lineLimit(3)
            }
        }
        .padding(DS.space(named: "s2"))
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.mint.opacity(0.08), in: RoundedRectangle(cornerRadius: DS.radius(named: "input")))
        .padding(.vertical, 2)
    }
}

struct UnknownRowView: View {
    let type: String
    let text: String

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            AuthorBadge(text: String(type.prefix(2)).uppercased(), color: DS.frameTextMuted)
            VStack(alignment: .leading, spacing: 2) {
                Text("(\(type))")
                    .font(DS.font(named: "meta").weight(.semibold))
                    .foregroundStyle(DS.frameTextMuted)
                if !text.isEmpty {
                    Text(text)
                        .font(DS.font(named: "body"))
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
    }
}

struct RecalledRow: View {
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            AuthorBadge(text: "我", color: DS.accent)
            Text("消息已撤回")
                .font(DS.font(named: "body"))
                .italic()
                .foregroundStyle(DS.frameTextMuted)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
        .accessibilityLabel("消息已撤回")
    }
}

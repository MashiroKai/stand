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

    public init(message: MirroredMessage, resolvedAsks: [String: String] = [:],
                attachments: AttachmentStore? = nil, onRecall: (() -> Void)? = nil,
                onAskAnswer: ((String, [String]) -> Void)? = nil,
                isSubmittingAsks: Set<String> = []) {
        self.message = message
        self.resolvedAsks = resolvedAsks
        self.attachments = attachments
        self.onRecall = onRecall
        self.onAskAnswer = onAskAnswer
        self.isSubmittingAsks = isSubmittingAsks
    }

    public var body: some View {
        Group {
            if message.recalled {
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
            AiMessageView(text: text, model: model, durationMs: durationMs, thinking: thinking,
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

/// 气泡横向预算（web --ds-bubble-max-w 80% 的原生适应档：双栏桌面列宽大，
/// 固定上限；手机窄列实际由屏宽约束）。desktop 520 / iOS 300。
private var bubbleMaxWidth: CGFloat {
    #if os(macOS)
    520
    #else
    300
    #endif
}

/// user 泡形（web .bubble：radius card-lg 16，右下角收 badge 4 = 尾向）。
private func userBubbleShape() -> some Shape {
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

    var body: some View {
        Group {
            if injected {
                // 注入行（web .bubble.injected：归属 = 我方，底 = sapphire 12% 洗选）。
                HStack(alignment: .top, spacing: 10) {
                    AuthorBadge(text: "系", color: DS.injected)
                    VStack(alignment: .leading, spacing: DS.space(named: "small")) {
                        Text("注入 · \(source ?? "system")")
                            .font(DS.font(named: "meta").weight(.semibold))
                            .foregroundStyle(DS.injected)
                        if let header, !header.isEmpty {
                            Text(header)
                                .font(DS.font(named: "meta"))
                                .foregroundStyle(DS.frameTextMuted)
                                .lineLimit(2)
                        }
                        if let quote {
                            QuoteBlock(quote: quote)
                        }
                        if !text.isEmpty {
                            Text(text)
                                .font(DS.font(named: "body"))
                                .foregroundStyle(DS.text)
                                .textSelection(.enabled)
                                .padding(.horizontal, bubblePadX)
                                .padding(.vertical, bubblePadY)
                                .background(DS.injectedBg,
                                            in: RoundedRectangle(cornerRadius: DS.radius(named: "cardLg")))
                                .frame(maxWidth: bubbleMaxWidth, alignment: .leading)
                        }
                        if !attachments.isEmpty {
                            attachmentRow
                        }
                        Text(MessageTime.label(timestampMs))
                            .font(DS.font(named: "meta"))
                            .foregroundStyle(DS.frameTextMuted)
                    }
                    Spacer(minLength: 0)
                }
            } else {
                // user 文本泡（web .bubble.user：绿底右贴 + 底右小角；媒体/文件独立行）。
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
                                .frame(maxWidth: bubbleMaxWidth, alignment: .trailing)
                        }
                        if !attachments.isEmpty {
                            attachmentRow
                        }
                        Text(MessageTime.label(timestampMs))
                            .font(DS.font(named: "meta"))
                            .foregroundStyle(DS.frameTextMuted)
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

// MARK: - ai 消息

/// AI 泡形（web .bubble：radius card-lg 16；user 尾角在右下，AI 面无尾角收档）。
private func aiBubbleShape() -> some Shape {
    RoundedRectangle(cornerRadius: DS.radius(named: "cardLg"))
}

struct AiMessageView: View {
    let text: String
    let model: String?
    let durationMs: Int64?
    let thinking: String?
    let timestampMs: Int64
    /// 流式在飞（live 轮）：渲染尾随光标。
    var isStreaming: Bool = false

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            AuthorBadge(text: "AI", color: DS.frameTextMuted)
            VStack(alignment: .leading, spacing: DS.space(named: "small")) {
                if let thinking, !thinking.isEmpty {
                    ThinkingRow(thinking: thinking)
                }
                if !text.isEmpty {
                    MarkdownBlocksView(markdown: text, showCaret: isStreaming)
                        .textSelection(.enabled)
                        .padding(.horizontal, bubblePadX)
                        .padding(.vertical, bubblePadY)
                        .background(DS.bubbleAi, in: aiBubbleShape())
                        .frame(maxWidth: bubbleMaxWidth, alignment: .leading)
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
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("AI 消息：\(text)")
    }

    @ViewBuilder
    private var footer: some View {
        let bits: [String] = [
            durationMs.flatMap { formatDuration($0) }.map { "· \($0)" } ?? "",
            model.map { "· \($0)" } ?? "",
        ].filter { !$0.isEmpty }
        Text("\(MessageTime.label(timestampMs))\(bits.joined())")
            .font(DS.font(named: "meta"))
            .foregroundStyle(DS.frameTextMuted)
    }
}

/// 思考行（web 参照：5 行窗口内滚；原生面 5 行限高 + 次要色）。
struct ThinkingRow: View {
    let thinking: String

    var body: some View {
        Text(thinking)
            .font(DS.font(named: "hint"))
            .foregroundStyle(DS.frameTextMuted)
            .lineLimit(5)
            .padding(DS.space(named: "s2"))
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: DS.radius(named: "input")))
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

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.15)) { expanded.toggle() }
            } label: {
                HStack(spacing: DS.space(named: "s2")) {
                    statusIcon
                    VStack(alignment: .leading, spacing: DS.space(named: "hair")) {
                        Text(summary.isEmpty ? label : "\(label) — \(summary)")
                            .font(DS.font(named: "body"))
                            .foregroundStyle(isError ? DS.statusError : DS.text)
                            .lineLimit(1)
                        if isError {
                            Text("失败")
                                .font(DS.font(named: "meta").weight(.semibold))
                                .foregroundStyle(DS.statusError)
                        }
                    }
                    Spacer(minLength: 0)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .font(DS.font(named: "meta"))
                        .foregroundStyle(DS.frameTextMuted)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("工具卡：\(label)\(summary.isEmpty ? "" : "— \(summary)")")
            .accessibilityHint(expanded ? "收起" : "展开全文")

            if expanded {
                VStack(alignment: .leading, spacing: DS.space(named: "small")) {
                    if let input, !input.isEmpty {
                        Text(input)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundStyle(DS.frameTextMuted)
                            .lineLimit(6)
                            .padding(DS.space(named: "small"))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: DS.radius(named: "chip")))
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
            }
        }
        .padding(.vertical, DS.space(named: "s1"))
    }

    @ViewBuilder
    private var statusIcon: some View {
        // 持久行只有终态（isError）；running 态只出现在 live 轮（LiveToolCard 渲染）。
        // 状态色 = web --status-success/error-icon 双档（DS.statusSuccess/statusError）。
        if isError {
            Image(systemName: "xmark.circle.fill")
                .foregroundStyle(DS.statusError)
        } else {
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(DS.statusSuccess)
        }
    }
}

/// live 在飞工具卡（running 态：spinner + 流式入参）。
struct LiveToolCardView: View {
    let card: LiveToolCard
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.15)) { expanded.toggle() }
            } label: {
                HStack(spacing: DS.space(named: "s2")) {
                    if card.isRunning {
                        ProgressView().controlSize(.small)
                    } else if card.isError {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(DS.statusError)
                    } else {
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(DS.statusSuccess)
                    }
                    Text(card.summary.isEmpty ? card.label : "\(card.label) — \(card.summary)")
                        .font(DS.font(named: "body"))
                        .foregroundStyle(card.isError ? DS.statusError : DS.text)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if !card.content.isEmpty {
                        Image(systemName: expanded ? "chevron.up" : "chevron.down")
                            .font(DS.font(named: "meta"))
                            .foregroundStyle(DS.frameTextMuted)
                    }
                }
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
                .padding(.top, DS.space(named: "small"))
            }
        }
        .padding(.vertical, DS.space(named: "s1"))
    }
}

// MARK: - ask 行（ask 模式问答面）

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

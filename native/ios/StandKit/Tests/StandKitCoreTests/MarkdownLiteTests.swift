// MarkdownLite 解析测试（B-3 渲染面子集）：块级结构 + 行内 span + 如实降级面。

import XCTest
@testable import StandKitCore

final class MarkdownLiteTests: XCTestCase {

    func testHeadingsParagraphsAndDivider() {
        let blocks = MarkdownLite.parse("""
        ## 滚动预算结论

        正文一段。

        ---
        ### 子节
        """)
        XCTAssertEqual(blocks.count, 4)
        XCTAssertEqual(blocks[0], .heading(level: 2, spans: [.text("滚动预算结论")]))
        XCTAssertEqual(blocks[1], .paragraph(spans: [.text("正文一段。")]))
        XCTAssertEqual(blocks[2], .divider)
        XCTAssertEqual(blocks[3], .heading(level: 3, spans: [.text("子节")]))
    }

    func testCodeFenceWithLanguage() {
        let blocks = MarkdownLite.parse("""
        前:
        ```swift
        let a = 1
        let b = 2
        ```
        后
        """)
        XCTAssertEqual(blocks.count, 3)
        XCTAssertEqual(blocks[1], .codeFence(lang: "swift", text: "let a = 1\nlet b = 2"))
    }

    func testUnterminatedCodeFenceSwallowsToEOF() {
        let blocks = MarkdownLite.parse("```bash\nls -la")
        XCTAssertEqual(blocks.count, 1)
        XCTAssertEqual(blocks[0], .codeFence(lang: "bash", text: "ls -la"))
    }

    func testListsOrderedAndUnorderedWithIndent() {
        let blocks = MarkdownLite.parse("""
        - 顶层项
          - 嵌套项
        1. 第一
        2) 第二
        """)
        XCTAssertEqual(blocks[0], .listItem(marker: "•", indent: 0, spans: [.text("顶层项")]))
        XCTAssertEqual(blocks[1], .listItem(marker: "•", indent: 1, spans: [.text("嵌套项")]))
        XCTAssertEqual(blocks[2], .listItem(marker: "1.", indent: 0, spans: [.text("第一")]))
        XCTAssertEqual(blocks[3], .listItem(marker: "2.", indent: 0, spans: [.text("第二")]))
    }

    func testBlockquoteMergesLines() {
        let blocks = MarkdownLite.parse("> 第一行\n> 第二行")
        XCTAssertEqual(blocks.count, 1)
        XCTAssertEqual(blocks[0], .blockquote(spans: [.text("第一行\n第二行")]))
    }

    func testInlineSpans() {
        let spans = MarkdownLite.parseInline("平均 **58.3**，p95 帧耗 `18.2ms`，见 [预算](https://e.example/p)。")
        XCTAssertEqual(spans, [
            .text("平均 "),
            .bold([.text("58.3")]),
            .text("，p95 帧耗 "),
            .code("18.2ms"),
            .text("，见 "),
            .link(url: "https://e.example/p", label: "预算"),
            .text("。"),
        ])
    }

    func testItalicSpan() {
        XCTAssertEqual(MarkdownLite.parseInline("斜体 *x* 结束"), [.text("斜体 "), .italic([.text("x")]), .text(" 结束")])
    }

    func testImageSyntaxBecomesLinkSpan() {
        // 原生面图片不在 markdown 内嵌（走附件面）：![alt](url) → 链接 span 如实降级。
        XCTAssertEqual(MarkdownLite.parseInline("![截图](/tmp/a.png)"),
                       [.link(url: "/tmp/a.png", label: "截图")])
    }

    func testUnclosedEmphasisStaysLiteral() {
        // 未闭合 ** 不吞全文（子集面：如实保留字面）。
        let spans = MarkdownLite.parseInline("a ** b")
        XCTAssertEqual(spans, [.text("a ** b")])
    }

    func testEmptyAndPlainInput() {
        XCTAssertEqual(MarkdownLite.parse(""), [])
        XCTAssertEqual(MarkdownLite.parse("纯文本"), [.paragraph(spans: [.text("纯文本")])])
    }

    func testMathLikeLineRendersAsPlainText() {
        // 数学/HTML 不在子集：按纯文本段落如实降级（README 登记面）。
        XCTAssertEqual(MarkdownLite.parse("$E=mc^2$"),
                       [.paragraph(spans: [.text("$E=mc^2$")])])
    }
}

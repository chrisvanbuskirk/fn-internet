import SwiftUI

enum MarkdownTableAlignment: Equatable, Sendable {
    case left
    case center
    case right

    var textAlignment: TextAlignment {
        switch self {
        case .left: .leading
        case .center: .center
        case .right: .trailing
        }
    }

    var frameAlignment: Alignment {
        switch self {
        case .left: .leading
        case .center: .center
        case .right: .trailing
        }
    }
}

struct MarkdownTable: Equatable, Sendable {
    let headers: [String]
    let alignments: [MarkdownTableAlignment]
    let rows: [[String]]
}

enum MarkdownBlock: Equatable, Sendable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case unorderedList([String])
    case orderedList([String])
    case quote([String])
    case code(String)
    case table(MarkdownTable)
    case horizontalRule
}

indirect enum MarkdownInline: Equatable, Sendable {
    case text(String)
    case code(String)
    case strong([MarkdownInline])
    case emphasis([MarkdownInline])
    case strikethrough([MarkdownInline])
}

/// Linear-time, text-only Markdown parser for on-board agent answers.
///
/// Security boundary: answers never produce raw HTML, arbitrary clickable links, or remote images.
/// Only core-verified `item:ID` / `item:ID@seconds` citations become interactive links.
enum AnswerMarkdownParser {
    private static let maxInlineDepth = 4

    static func parseBlocks(_ raw: String) -> [MarkdownBlock] {
        let normalized = raw
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var blocks: [MarkdownBlock] = []
        var i = 0

        while i < lines.count {
            let line = lines[i]
            if line.trimmingCharacters(in: .whitespaces).isEmpty {
                i += 1
                continue
            }

            if let fenceLen = fencePrefixLength(line) {
                var body: [String] = []
                i += 1
                while i < lines.count && !isClosingFence(lines[i], minLength: fenceLen) {
                    body.append(lines[i])
                    i += 1
                }
                if i < lines.count { i += 1 }
                blocks.append(.code(body.joined(separator: "\n")))
                continue
            }

            if let heading = parseHeading(line) {
                blocks.append(.heading(level: heading.level, text: heading.text))
                i += 1
                continue
            }

            if isHorizontalRule(line) {
                blocks.append(.horizontalRule)
                i += 1
                continue
            }

            // GFM pipe table: header row + separator row (+ 0 or more body rows).
            if i + 1 < lines.count, let table = parseTable(lines: lines, start: i) {
                blocks.append(.table(table.table))
                i = table.nextIndex
                continue
            }

            if unorderedListContent(line) != nil {
                var items: [String] = []
                while i < lines.count, let content = unorderedListContent(lines[i]) {
                    items.append(content)
                    i += 1
                }
                blocks.append(.unorderedList(items))
                continue
            }

            if orderedListContent(line) != nil {
                var items: [String] = []
                while i < lines.count, let content = orderedListContent(lines[i]) {
                    items.append(content)
                    i += 1
                }
                blocks.append(.orderedList(items))
                continue
            }

            if quoteContent(line) != nil {
                var quoted: [String] = []
                while i < lines.count, let content = quoteContent(lines[i]) {
                    quoted.append(content)
                    i += 1
                }
                blocks.append(.quote(quoted))
                continue
            }

            var para: [String] = []
            while i < lines.count {
                let current = lines[i]
                if current.trimmingCharacters(in: .whitespaces).isEmpty { break }
                if isBlockStart(lines: lines, index: i) { break }
                para.append(current)
                i += 1
            }
            if !para.isEmpty {
                blocks.append(.paragraph(para.joined(separator: "\n")))
            }
        }

        return blocks
    }

    static func parseInline(_ text: String, depth: Int = 0) -> [MarkdownInline] {
        guard !text.isEmpty else { return [] }
        if depth >= maxInlineDepth { return [.text(text)] }

        let chars = Array(text)
        let count = chars.count
        var out: [MarkdownInline] = []
        var plain = ""

        func flush() {
            guard !plain.isEmpty else { return }
            if case .text(let prev) = out.last {
                out[out.count - 1] = .text(prev + plain)
            } else {
                out.append(.text(plain))
            }
            plain = ""
        }

        var i = 0
        while i < count {
            let ch = chars[i]

            // Inline code: `code` (single-line)
            if ch == "`" {
                if let end = findChar("`", in: chars, from: i + 1), end > i + 1 {
                    let slice = String(chars[(i + 1)..<end])
                    if !slice.contains("\n") {
                        flush()
                        out.append(.code(slice))
                        i = end + 1
                        continue
                    }
                }
            }

            // Bold: **text**
            if ch == "*", i + 1 < count, chars[i + 1] == "*", !isSpace(chars, at: i + 2) {
                if let end = findClosing(chars, from: i + 2, marker: ["*", "*"], boundaryCheck: false) {
                    flush()
                    let inner = String(chars[(i + 2)..<end])
                    out.append(.strong(parseInline(inner, depth: depth + 1)))
                    i = end + 2
                    continue
                }
            }

            // Bold: __text__ (word-boundary guarded so snake_case stays literal)
            if ch == "_", i + 1 < count, chars[i + 1] == "_", !isWord(chars, at: i - 1), !isSpace(chars, at: i + 2) {
                if let end = findClosing(chars, from: i + 2, marker: ["_", "_"], boundaryCheck: true) {
                    flush()
                    let inner = String(chars[(i + 2)..<end])
                    out.append(.strong(parseInline(inner, depth: depth + 1)))
                    i = end + 2
                    continue
                }
            }

            // Strikethrough: ~~text~~
            if ch == "~", i + 1 < count, chars[i + 1] == "~", !isSpace(chars, at: i + 2) {
                if let end = findClosing(chars, from: i + 2, marker: ["~", "~"], boundaryCheck: false) {
                    flush()
                    let inner = String(chars[(i + 2)..<end])
                    out.append(.strikethrough(parseInline(inner, depth: depth + 1)))
                    i = end + 2
                    continue
                }
            }

            // Italic: *text* (not **)
            if ch == "*", (i + 1 >= count || chars[i + 1] != "*"), !isSpace(chars, at: i + 1) {
                if let end = findClosing(chars, from: i + 1, marker: ["*"], boundaryCheck: false) {
                    flush()
                    let inner = String(chars[(i + 1)..<end])
                    out.append(.emphasis(parseInline(inner, depth: depth + 1)))
                    i = end + 1
                    continue
                }
            }

            // Italic: _text_ (word-boundary guarded so snake_case stays literal)
            if ch == "_", (i + 1 >= count || chars[i + 1] != "_"), !isWord(chars, at: i - 1), !isSpace(chars, at: i + 1) {
                if let end = findClosing(chars, from: i + 1, marker: ["_"], boundaryCheck: true) {
                    flush()
                    let inner = String(chars[(i + 1)..<end])
                    out.append(.emphasis(parseInline(inner, depth: depth + 1)))
                    i = end + 1
                    continue
                }
            }

            plain.append(ch)
            i += 1
        }

        flush()
        return out
    }

    // MARK: - Block helpers

    private static func isBlockStart(lines: [String], index: Int) -> Bool {
        let line = lines[index]
        if fencePrefixLength(line) != nil
            || parseHeading(line) != nil
            || isHorizontalRule(line)
            || unorderedListContent(line) != nil
            || orderedListContent(line) != nil
            || quoteContent(line) != nil {
            return true
        }
        if index + 1 < lines.count, isTableHeader(lines[index], separator: lines[index + 1]) {
            return true
        }
        return false
    }

    private static func stripUpTo3LeadingSpaces(_ line: String) -> Substring {
        var idx = line.startIndex
        var count = 0
        while idx < line.endIndex && count < 3 && (line[idx] == " " || line[idx] == "\t") {
            idx = line.index(after: idx)
            count += 1
        }
        return line[idx...]
    }

    private static func fencePrefixLength(_ line: String) -> Int? {
        let rest = stripUpTo3LeadingSpaces(line)
        var ticks = 0
        for ch in rest {
            if ch == "`" { ticks += 1 } else { break }
        }
        return ticks >= 3 ? ticks : nil
    }

    private static func isClosingFence(_ line: String, minLength: Int) -> Bool {
        let rest = stripUpTo3LeadingSpaces(line).trimmingCharacters(in: .whitespaces)
        return rest.count >= minLength && rest.allSatisfy { $0 == "`" }
    }

    private static func parseHeading(_ line: String) -> (level: Int, text: String)? {
        let rest = stripUpTo3LeadingSpaces(line)
        var hashes = 0
        var idx = rest.startIndex
        while idx < rest.endIndex && rest[idx] == "#" && hashes < 6 {
            hashes += 1
            idx = rest.index(after: idx)
        }
        guard hashes > 0, idx < rest.endIndex, rest[idx] == " " || rest[idx] == "\t" else { return nil }
        var title = rest[idx...].trimmingCharacters(in: .whitespaces)
        // Strip optional trailing closing `#` sequence
        while title.hasSuffix("#") { title.removeLast() }
        title = title.trimmingCharacters(in: .whitespaces)
        guard !title.isEmpty else { return nil }
        return (min(4, hashes), title)
    }

    private static func isHorizontalRule(_ line: String) -> Bool {
        let compact = stripUpTo3LeadingSpaces(line).trimmingCharacters(in: .whitespaces)
        guard compact.count >= 3 else { return false }
        return compact.allSatisfy { $0 == "-" } || compact.allSatisfy { $0 == "*" } || compact.allSatisfy { $0 == "_" }
    }

    private static func unorderedListContent(_ line: String) -> String? {
        let rest = stripUpTo3LeadingSpaces(line)
        guard let first = rest.first, first == "-" || first == "*" || first == "•" else { return nil }
        let after = rest.dropFirst()
        guard let space = after.first, space == " " || space == "\t" else { return nil }
        return after.drop(while: { $0 == " " || $0 == "\t" }).description
    }

    private static func orderedListContent(_ line: String) -> String? {
        let rest = stripUpTo3LeadingSpaces(line)
        var idx = rest.startIndex
        var digits = 0
        while idx < rest.endIndex && rest[idx].isNumber {
            digits += 1
            idx = rest.index(after: idx)
        }
        guard digits > 0, idx < rest.endIndex, rest[idx] == "." || rest[idx] == ")" else { return nil }
        let afterMark = rest.index(after: idx)
        guard afterMark < rest.endIndex, rest[afterMark] == " " || rest[afterMark] == "\t" else { return nil }
        return rest[afterMark...].drop(while: { $0 == " " || $0 == "\t" }).description
    }

    private static func quoteContent(_ line: String) -> String? {
        let rest = stripUpTo3LeadingSpaces(line)
        guard rest.first == ">" else { return nil }
        let after = rest.dropFirst()
        if after.first == " " { return String(after.dropFirst()) }
        return String(after)
    }

    // MARK: - GFM Table helpers

    private static func isTableHeader(_ headerLine: String, separator: String) -> Bool {
        guard headerLine.contains("|"), separator.contains("|") || separator.contains("-") else { return false }
        let headers = splitTableRow(headerLine)
        guard !headers.isEmpty, let alignments = parseTableAlignments(separator) else { return false }
        return alignments.count == headers.count || (headers.count >= 2 && alignments.count >= 2)
    }

    private static func parseTable(lines: [String], start: Int) -> (table: MarkdownTable, nextIndex: Int)? {
        guard start + 1 < lines.count else { return nil }
        let headerLine = lines[start]
        let sepLine = lines[start + 1]
        guard isTableHeader(headerLine, separator: sepLine) else { return nil }
        let rawHeaders = splitTableRow(headerLine)
        guard let rawAlignments = parseTableAlignments(sepLine), !rawHeaders.isEmpty else { return nil }

        let colCount = max(rawHeaders.count, rawAlignments.count)
        let headers = padRow(rawHeaders, to: colCount)
        let alignments = padAlignments(rawAlignments, to: colCount)

        var rows: [[String]] = []
        var idx = start + 2
        while idx < lines.count {
            let line = lines[idx]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty || !trimmed.contains("|") { break }
            if fencePrefixLength(line) != nil || parseHeading(line) != nil || isHorizontalRule(line) { break }
            let cells = splitTableRow(line)
            if cells.isEmpty { break }
            rows.append(padRow(cells, to: colCount))
            idx += 1
        }

        return (MarkdownTable(headers: headers, alignments: alignments, rows: rows), idx)
    }

    private static func splitTableRow(_ line: String) -> [String] {
        var trimmed = line.trimmingCharacters(in: .whitespaces)
        if trimmed.hasPrefix("|") { trimmed.removeFirst() }
        if trimmed.hasSuffix("|") && !trimmed.hasSuffix("\\|") { trimmed.removeLast() }
        var cells: [String] = []
        var current = ""
        var escaping = false
        for ch in trimmed {
            if escaping {
                current.append(ch)
                escaping = false
                continue
            }
            if ch == "\\" {
                escaping = true
                continue
            }
            if ch == "|" {
                cells.append(current.trimmingCharacters(in: .whitespaces))
                current = ""
            } else {
                current.append(ch)
            }
        }
        if escaping { current.append("\\") }
        cells.append(current.trimmingCharacters(in: .whitespaces))
        return cells
    }

    private static func parseTableAlignments(_ line: String) -> [MarkdownTableAlignment]? {
        let cells = splitTableRow(line)
        guard !cells.isEmpty else { return nil }
        var alignments: [MarkdownTableAlignment] = []
        for cell in cells {
            let token = cell.trimmingCharacters(in: .whitespaces)
            guard !token.isEmpty else { return nil }
            let startsColon = token.hasPrefix(":")
            let endsColon = token.hasSuffix(":")
            var inner = token
            if startsColon { inner.removeFirst() }
            if endsColon && !inner.isEmpty { inner.removeLast() }
            guard !inner.isEmpty, inner.allSatisfy({ $0 == "-" }) else { return nil }
            if startsColon && endsColon {
                alignments.append(.center)
            } else if endsColon {
                alignments.append(.right)
            } else {
                alignments.append(.left)
            }
        }
        return alignments
    }

    private static func padRow(_ row: [String], to count: Int) -> [String] {
        if row.count == count { return row }
        if row.count > count { return Array(row.prefix(count)) }
        return row + Array(repeating: "", count: count - row.count)
    }

    private static func padAlignments(_ list: [MarkdownTableAlignment], to count: Int) -> [MarkdownTableAlignment] {
        if list.count == count { return list }
        if list.count > count { return Array(list.prefix(count)) }
        return list + Array(repeating: .left, count: count - list.count)
    }

    // MARK: - Inline scan helpers

    private static func isSpace(_ chars: [Character], at index: Int) -> Bool {
        guard index >= 0 && index < chars.count else { return true }
        return chars[index].isWhitespace
    }

    private static func isWord(_ chars: [Character], at index: Int) -> Bool {
        guard index >= 0 && index < chars.count else { return false }
        let ch = chars[index]
        return ch.isLetter || ch.isNumber || ch == "_"
    }

    private static func findChar(_ target: Character, in chars: [Character], from start: Int) -> Int? {
        var i = start
        while i < chars.count {
            if chars[i] == target { return i }
            i += 1
        }
        return nil
    }

    private static func findClosing(_ chars: [Character], from start: Int, marker: [Character], boundaryCheck: Bool) -> Int? {
        let mLen = marker.count
        var pos = start
        while pos <= chars.count - mLen {
            var matched = true
            for k in 0..<mLen where chars[pos + k] != marker[k] {
                matched = false
                break
            }
            if matched {
                if pos > start && !isSpace(chars, at: pos - 1) {
                    if mLen == 1, pos + 1 < chars.count, chars[pos + 1] == marker[0] {
                        pos += 2
                        continue
                    }
                    if !boundaryCheck || !isWord(chars, at: pos + mLen) {
                        return pos
                    }
                }
            }
            pos += 1
        }
        return nil
    }
}

struct AnswerMarkdownView: View {
    let text: String
    let citations: [AgentCitation]
    let complete: Bool
    let preferences: AppPreferences
    let onOpenCitation: (AgentCitation) -> Void

    private var citationLookup: [String: AgentCitation] {
        Dictionary(citations.map { ($0.citationKey, $0) }, uniquingKeysWith: { first, _ in first })
    }

    private var blocks: [MarkdownBlock] {
        AnswerMarkdownParser.parseBlocks(text)
    }

    var body: some View {
        let lookup = citationLookup
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                blockView(block, lookup: lookup)
            }
        }
        .textSelection(.enabled)
        .environment(\.openURL, OpenURLAction { url in
            if url.scheme == "fninternet-cite",
               let encodedKey = url.pathComponents.dropFirst().first,
               let key = encodedKey.removingPercentEncoding,
               let citation = lookup[key] {
                onOpenCitation(citation)
                return .handled
            }
            return .systemAction
        })
    }

    @ViewBuilder
    private func blockView(_ block: MarkdownBlock, lookup: [String: AgentCitation]) -> some View {
        switch block {
        case .heading(let level, let text):
            Text(inlineAttributed(text, lookup: lookup))
                .font(headingFont(level))
                .padding(.top, level <= 2 ? 4 : 2)
                .accessibilityAddTraits(.isHeader)

        case .paragraph(let text):
            Text(inlineAttributed(text, lookup: lookup))
                .font(preferences.bodyFont)
                .lineSpacing(preferences.textSize.lineSpacing)

        case .unorderedList(let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("•")
                            .font(preferences.bodyFont.bold())
                            .foregroundStyle(.secondary)
                        Text(inlineAttributed(item, lookup: lookup))
                            .font(preferences.bodyFont)
                            .lineSpacing(preferences.textSize.lineSpacing)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(.leading, 4)

        case .orderedList(let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { idx, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\(idx + 1).")
                            .font(preferences.bodyFont.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .frame(minWidth: 20, alignment: .trailing)
                        Text(inlineAttributed(item, lookup: lookup))
                            .font(preferences.bodyFont)
                            .lineSpacing(preferences.textSize.lineSpacing)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(.leading, 2)

        case .quote(let lines):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 1.5)
                    .fill(Color.accentColor.opacity(0.6))
                    .frame(width: 3)
                Text(inlineAttributed(lines.joined(separator: "\n"), lookup: lookup))
                    .font(preferences.bodyFont)
                    .lineSpacing(preferences.textSize.lineSpacing)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, 2)

        case .code(let code):
            ScrollView(.horizontal, showsIndicators: true) {
                Text(verbatim: code)
                    .font(.system(.footnote, design: .monospaced))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
            }
            .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
            .overlay(
                RoundedRectangle(cornerRadius: 10)
                    .stroke(Color.secondary.opacity(0.2), lineWidth: 1)
            )

        case .table(let table):
            MarkdownTableView(table: table) { cell in
                inlineAttributed(cell, lookup: lookup)
            }

        case .horizontalRule:
            Divider()
                .padding(.vertical, 4)
        }
    }

    private func headingFont(_ level: Int) -> Font {
        switch level {
        case 1: .title3.bold()
        case 2: .headline
        default: .subheadline.weight(.semibold)
        }
    }

    private func inlineAttributed(_ raw: String, lookup: [String: AgentCitation]) -> AttributedString {
        renderNodes(AnswerMarkdownParser.parseInline(raw), lookup: lookup, intent: [], strikethrough: false)
    }

    private func renderNodes(
        _ nodes: [MarkdownInline],
        lookup: [String: AgentCitation],
        intent: InlinePresentationIntent,
        strikethrough: Bool
    ) -> AttributedString {
        var result = AttributedString()
        for node in nodes {
            switch node {
            case .text(let chunk):
                for part in CitationParser.parse(chunk) {
                    switch part {
                    case .text(let plain):
                        var span = AttributedString(plain)
                        if !intent.isEmpty { span.inlinePresentationIntent = intent }
                        if strikethrough { span.strikethroughStyle = .single }
                        result.append(span)
                    case .reference(_, _, let raw):
                        if let key = part.lookupKey, let cited = lookup[key] {
                            var linkText = AttributedString(citationLabel(cited))
                            linkText.foregroundColor = .accentColor
                            if !intent.isEmpty { linkText.inlinePresentationIntent = intent }
                            if strikethrough { linkText.strikethroughStyle = .single }
                            if cited.available != false,
                               let encoded = LibraryAPI.encodedSegment(key),
                               let url = URL(string: "fninternet-cite://cite/\(encoded)") {
                                linkText.link = url
                            }
                            result.append(linkText)
                        } else if complete {
                            var literal = AttributedString(raw)
                            if !intent.isEmpty { literal.inlinePresentationIntent = intent }
                            if strikethrough { literal.strikethroughStyle = .single }
                            result.append(literal)
                        }
                    }
                }
            case .code(let code):
                var span = AttributedString(" \(code) ")
                span.font = .system(.callout, design: .monospaced)
                span.backgroundColor = Color.secondary.opacity(0.14)
                if strikethrough { span.strikethroughStyle = .single }
                result.append(span)
            case .strong(let children):
                result.append(renderNodes(children, lookup: lookup, intent: intent.union(.stronglyEmphasized), strikethrough: strikethrough))
            case .emphasis(let children):
                result.append(renderNodes(children, lookup: lookup, intent: intent.union(.emphasized), strikethrough: strikethrough))
            case .strikethrough(let children):
                result.append(renderNodes(children, lookup: lookup, intent: intent, strikethrough: true))
            }
        }
        return result
    }

    private func citationLabel(_ citation: AgentCitation) -> String {
        let shortTitle = citation.title.count > 44 ? String(citation.title.prefix(43)) + "…" : citation.title
        if let seconds = citation.seconds {
            return "\(shortTitle) · \(PodcastTime.format(seconds))"
        }
        return shortTitle
    }
}

private struct MarkdownTableView: View {
    let table: MarkdownTable
    let formatCell: (String) -> AttributedString

    var body: some View {
        ScrollView(.horizontal, showsIndicators: true) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                // Header row
                GridRow {
                    ForEach(Array(table.headers.enumerated()), id: \.offset) { col, header in
                        let align = col < table.alignments.count ? table.alignments[col] : .left
                        Text(formatCell(header))
                            .font(.subheadline.weight(.semibold))
                            .multilineTextAlignment(align.textAlignment)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(minWidth: 72, maxWidth: 260, alignment: align.frameAlignment)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                    }
                }
                .background(Color.secondary.opacity(0.12))

                Divider()

                // Body rows
                ForEach(Array(table.rows.enumerated()), id: \.offset) { rowIdx, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { col, cell in
                            let align = col < table.alignments.count ? table.alignments[col] : .left
                            Text(formatCell(cell))
                                .font(.subheadline)
                                .multilineTextAlignment(align.textAlignment)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(minWidth: 72, maxWidth: 260, alignment: align.frameAlignment)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                        }
                    }
                    .background(rowIdx % 2 == 1 ? Color.secondary.opacity(0.05) : Color.clear)

                    if rowIdx < table.rows.count - 1 {
                        Divider()
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .overlay(
                RoundedRectangle(cornerRadius: 10)
                    .stroke(Color.secondary.opacity(0.25), lineWidth: 1)
            )
        }
    }
}

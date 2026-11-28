import Foundation
import ImageIO

/// The images of a report page's Markdown ("pages" in `docs/product/report-page-components.md`): drawn only from a
/// `data:image/…` URL, so a page never makes the app read a file or request an address, and each one opens in the image
/// viewer. Any other image stays its description.
public enum ReportImages {
  /// An image a page shows: its description and its `data:image/…` URL.
  public struct Embedded: Equatable, Sendable {
    public var alt: String
    public var source: String

    public init(alt: String, source: String) {
      self.alt = alt
      self.source = source
    }
  }

  /// The bytes of an image carried inline as a `data:image/…` URL (base64 or percent-encoded); nil for any other
  /// source, a `data:` URL of another type (`data:application/octet-stream`) included, and for one that cannot be read.
  public static func bytes(of source: String) -> Data? {
    guard let header = header(of: source), let comma = source.firstIndex(of: ",") else { return nil }
    guard let body = percentDecoded(source[source.index(after: comma)...]) else { return nil }
    guard header.hasSuffix(";base64") else { return body }
    let compact = String(decoding: body, as: UTF8.self).filter { !$0.isWhitespace }
    return Data(base64Encoded: compact)
  }

  /// The bytes `text` stands for, each `%XX` decoded straight into its byte, once, so a percent-encoded raster image
  /// keeps bytes that are no UTF-8; nil for a `%` not followed by two hex digits.
  private static func percentDecoded(_ text: Substring) -> Data? {
    var bytes = Data()
    var rest = Array(text.utf8)[...]
    while let byte = rest.popFirst() {
      guard byte == UInt8(ascii: "%") else {
        bytes.append(byte)
        continue
      }
      guard let high = rest.popFirst().flatMap(hexValue), let low = rest.popFirst().flatMap(hexValue) else {
        return nil
      }
      bytes.append(high << 4 | low)
    }
    return bytes
  }

  private static func hexValue(_ byte: UInt8) -> UInt8? {
    switch byte {
    case UInt8(ascii: "0")...UInt8(ascii: "9"): byte - UInt8(ascii: "0")
    case UInt8(ascii: "a")...UInt8(ascii: "f"): byte - UInt8(ascii: "a") + 10
    case UInt8(ascii: "A")...UInt8(ascii: "F"): byte - UInt8(ascii: "A") + 10
    default: nil
    }
  }

  /// Whether `source` is an embedded image's `data:image/…` URL, whether or not it can be drawn.
  static func isEmbedded(_ source: String) -> Bool { header(of: source) != nil }

  /// Whether `source` is an embedded image the app draws: a `data:image/…` URL whose bytes hold an image of a format the
  /// system decodes (an SVG does not), of no more pixels than `mostPixels`.
  public static func isDrawable(_ source: String) -> Bool { bytes(of: source).map(isDrawable) ?? false }

  public static func isDrawable(_ data: Data) -> Bool {
    CGImageSourceCreateWithData(data as CFData, nil).flatMap(size) != nil
  }

  /// How many pixels a place that shows an image needs at most.
  public enum Detail: Sendable {
    /// Beside a page's text, at the width of the screen.
    case page
    /// In the image viewer, which zooms in.
    case viewer

    var pixels: Double { self == .page ? 4_000_000 : 24_000_000 }
  }

  /// A few bytes can hold an image of any size, and some formats are decoded whole before they are reduced.
  static let mostPixels = 100_000_000.0

  /// The size in pixels written in the image's header; nil for one that cannot be read or is larger than `mostPixels`.
  private static func size(_ image: CGImageSource) -> (width: Double, height: Double)? {
    let options = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let properties = CGImageSourceCopyPropertiesAtIndex(image, 0, options) as? [CFString: Any],
      let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
      let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
      width > 0, height > 0, width * height <= mostPixels
    else { return nil }
    return (width, height)
  }

  /// An image with more pixels than `detail` needs, decoded with no more than that, and its scale to its own size; nil
  /// for any other, which can be decoded as it is where `isDrawable`.
  public static func reduced(_ data: Data, to detail: Detail) -> (image: CGImage, scale: Double)? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil), let (width, height) = size(source),
      width * height > detail.pixels
    else { return nil }
    let longest = max(width, height)
    let options =
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceThumbnailMaxPixelSize: max(1, Int(longest * (detail.pixels / (width * height)).squareRoot())),
      ] as CFDictionary
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
    return (image, Double(max(image.width, image.height)) / longest)
  }

  /// The lower-cased part of a `data:image/…` URL before its comma, without the `data:`; nil for any other source.
  private static func header(of source: String) -> String? {
    guard source.count > 5, source.prefix(5).lowercased() == "data:", let comma = source.firstIndex(of: ",") else {
      return nil
    }
    let header = source[source.index(source.startIndex, offsetBy: 5)..<comma].lowercased()
    let type = header.prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces)
    guard type.hasPrefix("image/"), type.count > "image/".count else { return nil }
    return header
  }

  // MARK: - Opening an image

  /// The scheme of the link that opens an embedded image in the viewer; never written by a page, so a link a page wrote
  /// cannot pass for one.
  static let openScheme = "octoboard-report-image"

  /// The link that opens `image` in the viewer.
  public static func openLink(for image: Embedded) -> URL? {
    var components = URLComponents()
    components.scheme = openScheme
    components.path = "open"
    components.queryItems = [
      URLQueryItem(name: "alt", value: image.alt), URLQueryItem(name: "src", value: image.source),
    ]
    return components.url
  }

  /// The image an open link (`openLink`) opens; nil for any other link, and for one whose image cannot be drawn.
  public static func opened(_ url: URL) -> Embedded? {
    guard url.scheme == openScheme, let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
      let source = items.first(where: { $0.name == "src" })?.value, isDrawable(source)
    else { return nil }
    return Embedded(alt: items.first { $0.name == "alt" }?.value ?? "", source: source)
  }

  // MARK: - The Markdown

  /// The scheme of the marker `prepared` puts after an image that was a link, carrying that link; never written by a
  /// page that means it, and taken out again by `makeOpenable`.
  static let linkedScheme = "octoboard-report-linked-image"

  /// `markdown` with each image that is a link (`[![alt](src)](href)`, or `[![alt][label]](href)`) written as the image
  /// followed by a marker link holding `href`, since Foundation's Markdown parser keeps a linked image only as its
  /// description; `makeOpenable` gives the image its link back. Code is left as written: fenced and indented code
  /// blocks, code spans, and a backslash-escaped bracket. Parse what this returns, rather than the page's text, wherever
  /// the images are read.
  public static func prepared(_ markdown: String) -> String {
    guard markdown.contains("[![") else { return markdown }
    var result = ""
    var prose = ""
    var fence: (character: Character, count: Int)?
    // The column of the list item's content a fence is open in, its closing fence measured from there.
    var fenceBase = 0
    // Whether an indented code block may start on this line: after a blank line, a heading or a closing fence, never
    // inside a paragraph, which it cannot interrupt.
    var codeMayStart = true
    var previousBlank = true
    var inIndentedCode = false
    // The columns where the content of each open list item starts, innermost last: a line indented to an item's content
    // belongs to the item, and is code only when indented four more.
    var items: [Int] = []
    func flush() {
      result += rewritingLinkedImages(prose)
      prose = ""
    }
    for line in markdown.split(separator: "\n", omittingEmptySubsequences: false).enumerated().map({
      ($0.offset == 0 ? "" : "\n") + $0.element
    }) {
      let content = line.hasPrefix("\n") ? line.dropFirst() : Substring(line)
      let blank = content.allSatisfy(\.isWhitespace)
      // A line indented less than the content of the list item a fence is open in ends the item and the fence (only a
      // paragraph takes a lazy line), and is read as any line outside them.
      if fence != nil, !blank, indentWidth(content) < fenceBase {
        fence = nil
        while let last = items.last, last > indentWidth(content) { items.removeLast() }
        previousBlank = false
        codeMayStart = true
      }
      if let open = fence {
        result += line
        if let closing = fenceMarker(content, from: fenceBase), closing.character == open.character,
          closing.count >= open.count,
          content.drop(while: { $0 == " " || $0 == "\t" }).dropFirst(closing.count).allSatisfy(\.isWhitespace)
        {
          fence = nil
          codeMayStart = true
        } else {
          codeMayStart = false
        }
        previousBlank = false
        continue
      }
      if blank {
        if inIndentedCode { result += line } else { prose += line }
        previousBlank = true
        codeMayStart = true
        continue
      }
      let indent = indentWidth(content)
      let item = listItemContent(content, indent: indent)
      // A list item ends at a line indented less than its content after a blank line, or at a new item to its left; a
      // line straight after the item's text continues it, however indented.
      if item != nil || previousBlank {
        while let last = items.last, last > indent { items.removeLast() }
      }
      // An indented code block runs while its lines are indented (or blank).
      if indent >= (items.last ?? 0) + 4, codeMayStart || inIndentedCode {
        flush()
        result += line
        inIndentedCode = true
        previousBlank = false
        continue
      }
      inIndentedCode = false
      previousBlank = false
      // A fence interrupts the text of the item it follows: indented less than that item's content, it ends the item.
      var container = items
      while let last = container.last, last > indent { container.removeLast() }
      if let open = fenceMarker(content, from: container.last ?? 0) {
        flush()
        result += line
        items = container
        fence = open
        fenceBase = container.last ?? 0
        continue
      }
      if let item { items.append(item) }
      prose += line
      codeMayStart = isHeading(content)
    }
    flush()
    return result
  }

  /// The fence `line` opens or closes with: three or more backticks or tildes indented at most three columns past
  /// `base`, the column the content of the list item it is in starts at (`prepared` ends the item first at a line to
  /// its left).
  private static func fenceMarker(_ line: Substring, from base: Int) -> (character: Character, count: Int)? {
    let text = line.drop { $0 == " " || $0 == "\t" }
    let indent = indentWidth(line)
    guard indent - base <= 3, let first = text.first, first == "`" || first == "~" else { return nil }
    let count = text.prefix { $0 == first }.count
    return count >= 3 ? (first, count) : nil
  }

  /// The column `line`'s text starts at, a tab reaching the next multiple of four.
  private static func indentWidth(_ line: Substring) -> Int {
    var width = 0
    for character in line {
      if character == " " {
        width += 1
      } else if character == "\t" {
        width += 4 - width % 4
      } else {
        break
      }
    }
    return width
  }

  /// The column the content of the list item `line` starts (with its text at `indent`) begins at: after its bullet
  /// (`-`, `+`, `*`) or number (`1.`, `1)`) and the one to four spaces that follow; nil where `line` starts no item.
  private static func listItemContent(_ line: Substring, indent: Int) -> Int? {
    let text = line.drop { $0 == " " || $0 == "\t" }
    var marker = 0
    if let first = text.first, "-+*".contains(first) {
      marker = 1
    } else {
      let digits = text.prefix { $0.isASCII && $0.isNumber }.count
      guard (1...9).contains(digits), let after = text.dropFirst(digits).first, after == "." || after == ")" else {
        return nil
      }
      marker = digits + 1
    }
    let rest = text.dropFirst(marker)
    guard rest.isEmpty || rest.first == " " || rest.first == "\t" else { return nil }
    let spaces = rest.prefix { $0 == " " }.count
    return indent + marker + (rest.allSatisfy(\.isWhitespace) || spaces > 4 ? 1 : max(spaces, 1))
  }

  /// Whether `line` is an ATX heading: one to six `#` after at most three spaces, then a space or the line's end.
  private static func isHeading(_ line: Substring) -> Bool {
    let indent = line.prefix { $0 == " " }
    guard indent.count <= 3 else { return false }
    let hashes = line[indent.endIndex...].prefix { $0 == "#" }
    guard (1...6).contains(hashes.count) else { return false }
    let rest = line[hashes.endIndex...]
    return rest.isEmpty || rest.first == " " || rest.first == "\t"
  }

  /// `text`, prose with no code block, with its linked images rewritten (`prepared`), code spans and escaped characters
  /// left as written.
  private static func rewritingLinkedImages(_ text: String) -> String {
    guard text.contains("[![") else { return text }
    var result = ""
    var rest = Substring(text)
    while let start = rest.firstIndex(where: { $0 == "`" || $0 == "[" || $0 == "\\" }) {
      result += rest[..<start]
      rest = rest[start...]
      if rest.first == "\\" {
        // An escaped character is literal, an escaped bracket opening no link.
        result += rest.prefix(2)
        rest = rest.dropFirst(2)
        continue
      }
      if rest.first == "`" {
        // A code span runs to the next run of as many backticks; an unclosed one is literal backticks.
        let ticks = rest.prefix { $0 == "`" }
        let after = rest[ticks.endIndex...]
        if let close = after.range(of: String(ticks)) {
          result += rest[..<close.upperBound]
          rest = rest[close.upperBound...]
        } else {
          result += ticks
          rest = after
        }
        continue
      }
      if let (image, href, end) = linkedImage(at: rest), let marker = linkedMarker(href) {
        result += image + "[\u{2060}](<\(marker)>)"
        rest = rest[end...]
      } else {
        result += "["
        rest = rest.dropFirst()
      }
    }
    return result + rest
  }

  /// The linked image `text` starts with: the image as written, its link's destination (escapes resolved, any title
  /// dropped), and where it ends.
  private static func linkedImage(at text: Substring) -> (Substring, String, Substring.Index)? {
    guard text.hasPrefix("[!["), let altEnd = closingBracket(in: text, from: text.index(text.startIndex, offsetBy: 3))
    else { return nil }
    let afterAlt = text.index(after: altEnd)
    guard afterAlt < text.endIndex else { return nil }
    let imageEnd: Substring.Index
    switch text[afterAlt] {
    case "(":
      guard let (_, end) = inlineDestination(text, after: afterAlt) else { return nil }
      imageEnd = end
    case "[":
      guard let close = closingBracket(in: text, from: text.index(after: afterAlt)) else { return nil }
      imageEnd = text.index(after: close)
    default:
      return nil
    }
    let image = text[text.index(after: text.startIndex)..<imageEnd]
    guard text[imageEnd...].hasPrefix("](") else { return nil }
    let open = text.index(after: imageEnd)
    guard let (href, end) = inlineDestination(text, after: open), !href.isEmpty else { return nil }
    return (image, href, end)
  }

  /// The first unescaped `]` of `text` from `start`.
  private static func closingBracket(in text: Substring, from start: Substring.Index) -> Substring.Index? {
    var index = start
    while index < text.endIndex {
      switch text[index] {
      case "\\": index = text.index(index, offsetBy: 2, limitedBy: text.endIndex) ?? text.endIndex
      case "]": return index
      default: index = text.index(after: index)
      }
    }
    return nil
  }

  /// The destination of the inline link or image whose `(` is at `open`, read as CommonMark reads it (in angle brackets,
  /// or with balanced unescaped parentheses; backslash escapes resolved), an optional title after it skipped, and the
  /// index after its `)`; nil where no destination is written so.
  private static func inlineDestination(_ text: Substring, after open: Substring.Index) -> (String, Substring.Index)? {
    var index = text.index(after: open)
    func skipSpaces() {
      while index < text.endIndex, text[index] == " " || text[index] == "\n" { index = text.index(after: index) }
    }
    /// The character a backslash at `index` escapes: ASCII punctuation, as CommonMark escapes it.
    func escaped() -> (Character, Substring.Index)? {
      guard text[index] == "\\", let next = text.index(index, offsetBy: 1, limitedBy: text.endIndex),
        next < text.endIndex, text[next].isASCII, text[next].isPunctuation || text[next].isSymbol
      else { return nil }
      return (text[next], text.index(after: next))
    }
    skipSpaces()
    var destination = ""
    if index < text.endIndex, text[index] == "<" {
      index = text.index(after: index)
      while index < text.endIndex, text[index] != ">" {
        if text[index] == "\n" || text[index] == "<" { return nil }
        if let (character, after) = escaped() {
          destination.append(character)
          index = after
          continue
        }
        destination.append(text[index])
        index = text.index(after: index)
      }
      guard index < text.endIndex else { return nil }
      index = text.index(after: index)
    } else {
      var depth = 0
      while index < text.endIndex {
        let character = text[index]
        if let (escapedCharacter, after) = escaped() {
          destination.append(escapedCharacter)
          index = after
          continue
        }
        if character.isWhitespace { break }
        if character == "(" { depth += 1 }
        if character == ")" {
          if depth == 0 { break }
          depth -= 1
        }
        destination.append(character)
        index = text.index(after: index)
      }
      guard depth == 0 else { return nil }
    }
    skipSpaces()
    if index < text.endIndex, let close = titleCloser(text[index]) {
      index = text.index(after: index)
      while index < text.endIndex, text[index] != close {
        if text[index] == "\\" { index = text.index(index, offsetBy: 1, limitedBy: text.endIndex) ?? text.endIndex }
        if index < text.endIndex { index = text.index(after: index) }
      }
      guard index < text.endIndex else { return nil }
      index = text.index(after: index)
      skipSpaces()
    }
    guard index < text.endIndex, text[index] == ")" else { return nil }
    return (destination, text.index(after: index))
  }

  private static func titleCloser(_ opener: Character) -> Character? {
    switch opener {
    case "\"": "\""
    case "'": "'"
    case "(": ")"
    default: nil
    }
  }

  /// The marker's destination for a linked image's `href`, every character a destination in angle brackets cannot hold
  /// escaped.
  private static func linkedMarker(_ href: String) -> String? {
    var components = URLComponents()
    components.scheme = linkedScheme
    components.path = "link"
    components.queryItems = [URLQueryItem(name: "href", value: href)]
    return components.url?.absoluteString
  }

  /// The link a marker (`prepared`) carries; nil for any other link.
  private static func markedLink(_ url: URL) -> URL? {
    guard url.scheme == linkedScheme,
      let href = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: {
        $0.name == "href"
      })?.value
    else { return nil }
    return URL(string: href)
  }

  /// An image run's description: its text, empty where the image has none (the parser puts an object replacement
  /// character in its place).
  private static func description(_ text: String) -> String { text == "\u{FFFC}" ? "" : text }

  /// Whether a link goes somewhere a tap can take the person: an absolute web or mail address. A linked image whose link
  /// is not one opens itself instead.
  public static func isOpenable(_ link: URL) -> Bool {
    ["http", "https", "mailto"].contains(link.scheme?.lowercased() ?? "")
  }

  /// What VoiceOver reads and offers on a prose piece holding images the app draws, which it reads as one element: an
  /// image inside the text cannot be activated and Textual reads it as nothing.
  public struct Readable: Equatable, Sendable {
    /// The piece's text, its blocks set apart, with each image the app draws named in its place (an image it does not
    /// draw keeps its description).
    public var label: String
    /// What the piece offers, in the order of the text: each image the app draws, and each link that goes somewhere a
    /// tap can take the person, with its text. A linked image's link comes before the image and carries the image's
    /// name, the image then marked `linked`, as the desktop offers them.
    public var actions: [Action]

    public enum Action: Equatable, Sendable {
      case image(Embedded, linked: Bool)
      case link(text: String, url: URL)
    }

    /// The images the app draws, in order.
    public var images: [Embedded] {
      actions.compactMap { if case .image(let image, _) = $0 { image } else { nil } }
    }
  }

  /// What VoiceOver reads and offers for `markdown`, a prose piece with no fenced code, images named by `name`; nil
  /// where the piece shows no image the app draws.
  public static func readable(_ markdown: String, name: (Embedded) -> String) -> Readable? {
    guard markdown.range(of: "data:", options: .caseInsensitive) != nil,
      let parsed = try? AttributedString(markdown: prepared(markdown))
    else { return nil }
    var label = ""
    var actions: [Readable.Action] = []
    // The link the last run was in, and where its action is, for the next run in it to add its text there.
    var openLink: (url: URL, at: Int)?
    // The image the last run was, by its name, and where its action is (nil for an image the app does not draw, which
    // has none), for its marker, right after it, to offer its link.
    var lastImage: (name: String, at: Int?)?
    var block: PresentationIntent?
    for run in parsed.runs {
      if let link = run.link, let href = markedLink(link) {
        if isOpenable(href), let last = lastImage {
          if let at = last.at, case .image(let image, _) = actions[at] {
            actions[at] = .image(image, linked: true)
            actions.insert(.link(text: last.name, url: href), at: at)
          } else {
            // An image the app does not draw shows as its description, still a link: offered by the image's name (its
            // description, or the caller's word for an image).
            actions.append(.link(text: last.name, url: href))
          }
        }
        openLink = nil
        lastImage = nil
        continue
      }
      // The parser keeps no break between blocks (a heading, a paragraph, a list item), so their words would run on.
      if run.presentationIntent != block {
        label += " "
        block = run.presentationIntent
      }
      var text = String(parsed[run.range].characters)
      // A marker goes only right after its image, so any other run leaves no image for one.
      lastImage = nil
      var image: Embedded?
      // The name an image the app does not draw offers its link by (its text in the label stays its description).
      var undrawn: String?
      if let source = run.imageURL?.absoluteString {
        let embedded = Embedded(alt: description(text), source: source)
        if isDrawable(source) {
          image = embedded
          text = name(embedded)
        } else {
          undrawn = name(embedded)
          text = embedded.alt
        }
      }
      label += text
      // A link's text may run over several runs (a word in bold inside it; an image inside it arrives only as its
      // description, as text), each added to the link's one action.
      if let link = run.link, isOpenable(link) {
        if let open = openLink, open.url == link, case .link(let before, _) = actions[open.at] {
          actions[open.at] = .link(text: before + text, url: link)
        } else {
          openLink = (link, actions.count)
          actions.append(.link(text: text, url: link))
        }
      } else {
        openLink = nil
      }
      if let image {
        lastImage = (text, actions.count)
        actions.append(.image(image, linked: false))
      } else if let undrawn {
        lastImage = (undrawn, nil)
      }
    }
    func tidy(_ text: String) -> String { text.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
    let readable = Readable(
      label: tidy(label),
      // A link whose text is only spaces (`[ ](url)`, or a link around an image the app does not draw with no
      // description) is offered by none.
      actions: actions.compactMap {
        guard case .link(let text, let url) = $0 else { return $0 }
        let named = tidy(text)
        return named.isEmpty ? nil : .link(text: named, url: url)
      })
    return readable.images.isEmpty ? nil : readable
  }

  /// Makes each image of `parsed` (parsed from what `prepared` returned) that the app draws (`isDrawable`) open in the
  /// viewer: an image that is no link becomes the link that opens it (`openLink`); one that was a link gets that link
  /// back, and `expand` (given the open link) takes its marker's place, a control of its own that opens the image; a link
  /// that is no absolute web or mail address is dropped, the image opening itself. Any other image is left as it is,
  /// showing as its description, a linked one with its link back; a marker after no image is dropped.
  public static func makeOpenable(_ parsed: inout AttributedString, expand: (URL) -> AttributedString) {
    var links: [(Range<AttributedString.Index>, URL)] = []
    var replacements: [(Range<AttributedString.Index>, AttributedString)] = []
    var image: (range: Range<AttributedString.Index>, open: URL?)?
    for run in parsed.runs {
      if let marker = run.link, let href = markedLink(marker) {
        if let previous = image, previous.range.upperBound == run.range.lowerBound, isOpenable(href) {
          links.append((previous.range, href))
          var control = previous.open.map(expand) ?? AttributedString()
          control.presentationIntent = run.presentationIntent
          replacements.append((run.range, control))
        } else {
          replacements.append((run.range, AttributedString()))
        }
        image = nil
        continue
      }
      guard let source = run.imageURL?.absoluteString else {
        image = nil
        continue
      }
      let alt = description(String(parsed[run.range].characters))
      let open = isDrawable(source) ? openLink(for: Embedded(alt: alt, source: source)) : nil
      if let open { links.append((run.range, open)) }
      image = (run.range, open)
    }
    // A linked image's own link comes after its open link and replaces it. The replacements go from the end, so the
    // earlier indices stay valid.
    for (range, link) in links { parsed[range].link = link }
    for (range, replacement) in replacements.reversed() { parsed.replaceSubrange(range, with: replacement) }
  }
}

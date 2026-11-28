import OctoboardClient
import SwiftUI

#if os(iOS)
  import UIKit

  /// A chip in the editor's text: the token it stands for, drawn as a tinted capsule of its glyph and name.
  final class ChipAttachment: NSTextAttachment {
    let token: ComposerToken

    init(token: ComposerToken) {
      self.token = token
      super.init(data: nil, ofType: nil)
    }

    required init?(coder: NSCoder) { nil }
  }

  /// How a chip is drawn: its glyph (a spinner's ring while its file is on its way), its name, and its full meaning for
  /// VoiceOver.
  struct ChipLook: Equatable {
    var symbol: LucideIcon
    var name: String
    /// How much of its file has arrived, from 0 to 1, while it is still on its way.
    var progress: Double?
    var accessibility: String

    /// The look of `token`, its attachment read from the editor's attachments.
    @MainActor static func of(_ token: ComposerToken, in editor: ComposerEditor) -> ChipLook {
      switch token {
      case .mention(let mention):
        switch mention.kind {
        case .directory: return ChipLook(symbol: .folder, name: mention.label, accessibility: mention.label)
        case .session:
          let title = editor.sessionTitle(mention.content) ?? mention.label
          return ChipLook(symbol: .messageSquare, name: title, accessibility: title)
        default: return ChipLook(symbol: .file, name: mention.label, accessibility: mention.label)
        }
      case .attachment(let id):
        let attachment = editor.attachments.first { $0.id == id }
        let name = attachment?.name ?? ""
        let symbol: LucideIcon = attachment?.route == .messageImage ? .image : .file
        let status = attachment.flatMap(editor.uploadStatus)
        let spoken = status.map { editor.l.app("composer.attachment.withStatus", editor.l.isolated(name), $0) }
        return ChipLook(
          symbol: symbol, name: name, progress: attachment?.path == nil ? attachment?.fraction ?? 0 : nil,
          accessibility: spoken ?? name)
      }
    }

    /// The chip drawn for `font`, at most 192 pt wide, tinted `tint`.
    func image(font: UIFont, tint: UIColor) -> UIImage {
      let height = ceil(font.lineHeight + 2)
      let glyphSide = font.pointSize
      let attributes: [NSAttributedString.Key: Any] = [
        .font: font, .foregroundColor: tint,
        .paragraphStyle: {
          let style = NSMutableParagraphStyle()
          style.lineBreakMode = .byTruncatingTail
          return style
        }(),
      ]
      let label = name as NSString
      let textWidth = ceil(label.size(withAttributes: attributes).width)
      let width = min(192, 6 + glyphSide + 4 + textWidth + 8)
      let format = UIGraphicsImageRendererFormat.preferred()
      return UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { _ in
        let bounds = CGRect(x: 0, y: 0, width: width, height: height)
        tint.withAlphaComponent(0.14).setFill()
        // Leave 3 pt between stacked capsules without changing TextKit line metrics or the tap target.
        UIBezierPath(roundedRect: bounds.insetBy(dx: 0, dy: 1.5), cornerRadius: 6).fill()
        let glyphRect = CGRect(x: 6, y: (height - glyphSide) / 2, width: glyphSide, height: glyphSide)
        if let progress {
          // Its file on its way: a ring filling as it arrives, in place of its glyph.
          let ring = UIBezierPath(ovalIn: glyphRect.insetBy(dx: 2, dy: 2))
          tint.withAlphaComponent(0.25).setStroke()
          ring.lineWidth = 2
          ring.stroke()
          let center = CGPoint(x: glyphRect.midX, y: glyphRect.midY)
          let arc = UIBezierPath(
            arcCenter: center, radius: glyphRect.width / 2 - 2, startAngle: -.pi / 2,
            endAngle: -.pi / 2 + 2 * .pi * max(0.05, progress), clockwise: true)
          tint.setStroke()
          arc.lineWidth = 2
          arc.stroke()
        } else {
          symbol.uiImage?.withTintColor(tint, renderingMode: .alwaysOriginal).draw(in: glyphRect)
        }
        let textRect = CGRect(
          x: glyphRect.maxX + 4, y: (height - font.lineHeight) / 2, width: width - glyphRect.maxX - 4 - 6,
          height: font.lineHeight)
        label.draw(
          with: textRect, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], attributes: attributes,
          context: nil)
      }
    }
  }
#endif

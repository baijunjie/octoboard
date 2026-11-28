#if os(iOS)
  import UIKit

  /// The clipboard `copyToPasteboard` and the composer copy to, and the composer and the terminal's image paste read: the
  /// system's.
  enum PasteClipboard {
    static var board: UIPasteboard {
      #if DEBUG
        if let demo { return demo }
      #endif
      return .general
    }

    #if DEBUG
      /// Under `-demoClipboard YES`, a clipboard of the app's own that starts with text on it: the Simulator shares the
      /// system's with the Mac it runs on, so a test must not write there.
      static let demo: UIPasteboard? = {
        guard UserDefaults.standard.bool(forKey: "demoClipboard") else { return nil }
        let board = UIPasteboard.withUniqueName()
        board.string = "no image"
        return board
      }()
    #endif
  }
#endif

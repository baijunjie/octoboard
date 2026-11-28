#if os(iOS)
  import SwiftTerm

  extension KittyKeyboardFlags {
    var supportsSuper: Bool { contains(.disambiguate) || contains(.reportAllKeys) }
  }

  /// One key picked on the shortcut bar. SwiftTerm exposes the negotiated flags but keeps its event encoder internal.
  enum TerminalShortcut {
    case escape, tab, left, up, down, right, home, end, pageUp, pageDown, insert, delete
    case function(Int), character(Character)

    static func printed(_ key: Character, shift: Bool) -> Character {
      guard shift else { return key }
      let plain = "1234567890`-=[]\\;',./"
      let upper = "!@#$%^&*()~_+{}|:\"<>?"
      if let index = Array(plain).firstIndex(of: key) { return Array(upper)[index] }
      return Character(key.uppercased())
    }

    /// xterm's modifier parameter is one plus the Shift/Alt/Ctrl bit mask. Use CSI u when negotiated, including
    /// release events when requested. A legacy combination without an encoding stays unavailable in the picker.
    func sequence(_ modifiers: KittyKeyboardModifiers, flags: KittyKeyboardFlags = []) -> String? {
      let parameter = modifiers.rawValue + 1
      let all = flags.contains(.reportAllKeys)
      let enhanced = flags.supportsSuper
      let hasSuper = modifiers.contains(.super)
      guard !hasSuper || enhanced else { return nil }
      let alt = modifiers.contains(.alt) ? "\u{1b}" : ""
      let shift = modifiers.contains(.shift)
      let ctrl = modifiers.contains(.ctrl)
      func csi(_ code: String, _ suffix: String, text: String = "", release: Bool = true) -> String {
        let prefix = "\u{1b}["
        let number = code == "1" && suffix != "~" && suffix != "u" && modifiers.isEmpty ? "" : code
        let parameterField = modifiers.isEmpty && text.isEmpty ? "" : ";\(parameter)"
        var value = prefix + number + parameterField + text + suffix
        if release && flags.contains(.reportEvents) { value += "\(prefix)\(code);\(parameter):3\(suffix)" }
        return value
      }
      switch self {
      case .escape:
        if enhanced { return csi("27", "u") }
        return ctrl || shift ? nil : alt + "\u{1b}"
      case .tab:
        if all || (enhanced && !modifiers.isEmpty) { return csi("9", "u", release: all) }
        return ctrl ? nil : alt + (shift ? "\u{1b}[Z" : "\t")
      case .up: return csi("1", "A")
      case .down: return csi("1", "B")
      case .right: return csi("1", "C")
      case .left: return csi("1", "D")
      case .home: return csi("1", "H")
      case .end: return csi("1", "F")
      case .insert: return csi("2", "~")
      case .delete: return csi("3", "~")
      case .pageUp: return csi("5", "~")
      case .pageDown: return csi("6", "~")
      case .function(let n):
        guard (1...12).contains(n) else { return nil }
        if n <= 4 {
          let letter = ["P", "Q", "R", "S"][n - 1]
          if modifiers.isEmpty && !enhanced { return "\u{1b}O" + letter }
          return n == 3 && enhanced ? csi("13", "~") : csi("1", letter)
        }
        return csi(String([15, 17, 18, 19, 20, 21, 23, 24][n - 5]), "~")
      case .character(let key):
        let printed = Self.printed(key, shift: shift)
        guard let base = key.asciiValue, let byte = printed.asciiValue else { return nil }
        if all || (enhanced && (ctrl || hasSuper || modifiers.contains(.alt))) {
          let alternate = flags.contains(.reportAlternates) && byte != base ? ":\(byte)" : ""
          let text = all && flags.contains(.reportText) && !ctrl && !hasSuper && alt.isEmpty ? ";\(byte)" : ""
          return csi("\(base)\(alternate)", "u", text: text)
        }
        guard ctrl else { return alt + String(printed) }
        let control: UInt8
        switch byte {
        case 64...95, 97...122: control = byte & 31
        case 32, 50: control = 0
        case 51...55: control = byte - 24
        case 47: control = 31
        case 126: control = 30
        case 56, 63: control = 127
        default: return nil
        }
        return alt + String(UnicodeScalar(control))
      }
    }
  }
#endif

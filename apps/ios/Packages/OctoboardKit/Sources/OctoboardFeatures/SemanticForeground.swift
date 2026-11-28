import SwiftUI

/// Marks and text have different contrast requirements. Named colours follow the current appearance.
enum SemanticForeground: String, CaseIterable {
  case successMark = "success-soft-foreground"
  case warningMark = "warning-soft-foreground"
  case dangerMark = "danger-soft-foreground"
  case successText = "tint-success-fg"
  case warningText = "tint-warning-fg"
  case dangerText = "tint-danger-fg"
  case fieldError = "danger"
  case muted = "app-muted"

  var assetName: String { "StatusGlyph/\(rawValue)" }
  var color: Color { Color(assetName, bundle: .main) }
}

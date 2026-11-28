import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The icon of a file row by its name and extension, muted ("Rows and the keyboard" in
/// `docs/product/project-pane.md`); a generic file icon for a name nothing recognises.
enum FileIcon {
  static func symbol(forFile name: String) -> String {
    let lower = name.lowercased()
    switch lower {
    case "license", "licence", "copying", "notice": return "checkmark.seal"
    case ".gitignore", ".gitattributes", ".gitmodules": return "arrow.triangle.branch"
    case "dockerfile", "makefile": return "terminal"
    default: break
    }
    guard let dot = lower.lastIndex(of: "."), dot != lower.startIndex else { return "doc" }
    switch lower[lower.index(after: dot)...] {
    case "swift", "ts", "tsx", "js", "jsx", "mjs", "cjs", "rs", "go", "py", "rb", "java", "kt", "c", "h", "cc", "cpp",
      "hpp", "m", "mm", "cs", "php", "lua", "dart", "scala", "html", "css", "scss", "vue", "svelte":
      return "chevron.left.forwardslash.chevron.right"
    case "sh", "bash", "zsh", "fish", "ps1", "bat": return "terminal"
    case "json", "yaml", "yml", "toml", "ini", "conf", "cfg", "xml", "plist", "env", "lock": return "gearshape"
    case "md", "markdown", "txt", "rtf", "pdf", "doc", "docx", "rst": return "doc.text"
    case "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "heic", "avif", "tiff": return "photo"
    case "mp3", "wav", "flac", "aac", "ogg", "m4a": return "waveform"
    case "mp4", "mov", "mkv", "avi", "webm": return "film"
    case "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "dmg": return "archivebox"
    case "csv", "tsv", "xls", "xlsx", "numbers": return "tablecells"
    case "db", "sqlite", "sqlite3": return "cylinder"
    case "ttf", "otf", "woff", "woff2": return "textformat"
    case "pem", "key", "crt", "cer", "p12": return "key"
    default: return "doc"
    }
  }

  static func symbol(for node: FileNode) -> String {
    switch node.entry.kind {
    case .directory: "folder"
    case .symlink: node.isFolder ? "folder.badge.gearshape" : "link"
    case .other: "questionmark.square.dashed"
    default: symbol(forFile: node.name)
    }
  }
}

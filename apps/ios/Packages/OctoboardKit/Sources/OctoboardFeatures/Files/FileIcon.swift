import OctoboardClient
import OctoboardProtocol

/// Keep the precedence and file families of the desktop's FileTypeIcon, including names with extra suffixes.
enum FileIcon {
  static func symbol(forFile name: String) -> LucideIcon {
    let lower = name.lowercased()
    switch lower {
    case ".gitignore", ".gitattributes", ".gitmodules", ".gitkeep": return .gitBranch
    case ".env", ".editorconfig", ".npmrc", ".yarnrc", ".prettierrc", ".eslintrc": return .fileCog
    default: break
    }
    if lower.hasPrefix(".env.") { return .fileCog }
    switch lower.prefix(while: { $0 != "." }) {
    case "license", "licence", "copying", "notice": return .scale
    case "dockerfile", "containerfile", "makefile", "gnumakefile", "justfile": return .fileTerminal
    default: break
    }
    guard let dot = lower.lastIndex(of: ".") else { return .file }
    switch lower[lower.index(after: dot)...] {
    case "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "svg", "tif", "tiff", "heic": return .fileImage
    case "mp3", "wav", "ogg", "flac", "aac", "m4a", "opus", "aiff": return .fileAudio
    case "mp4", "webm", "mov", "mkv", "avi", "m4v", "mpeg", "mpg": return .fileVideo
    case "zip", "gz", "bz2", "xz", "zst", "tar", "tgz", "7z", "rar", "jar", "war": return .fileArchive
    case "csv", "tsv", "xls", "xlsx", "ods": return .fileSpreadsheet
    case "sql", "sqlite", "sqlite3", "db": return .database
    case "pem", "key", "crt", "cer", "p12", "pfx", "pub": return .fileKey
    case "woff", "woff2", "ttf", "otf", "eot": return .fileType
    case "json", "jsonc", "json5", "ipynb": return .fileJson
    case "yaml", "yml", "toml", "ini", "conf", "cfg", "config", "properties", "lock": return .fileCog
    case "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd": return .fileTerminal
    case "md", "mdx", "markdown", "txt", "text", "rst", "rtf", "pdf", "doc", "docx", "odt", "log": return .fileText
    case "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "htm", "html", "css", "scss", "sass", "less", "vue",
      "svelte", "astro", "rs", "py", "pyi", "go", "java", "kt", "kts", "swift", "c", "h", "cc", "cpp", "cxx", "hpp",
      "cs", "fs", "fsx", "rb", "php", "lua", "r", "ex", "exs", "erl", "hrl", "hs", "scala", "dart", "zig", "xml",
      "graphql", "gql", "proto", "wasm":
      return .fileCode
    default: return .file
    }
  }

  static func symbol(for node: FileNode, expanded: Bool) -> LucideIcon {
    switch node.entry.kind {
    case .directory: expanded ? .folderOpen : .folder
    case .symlink: node.isFolder ? .folderSymlink : .fileSymlink
    case .other: .fileQuestion
    default: symbol(forFile: node.name)
    }
  }
}

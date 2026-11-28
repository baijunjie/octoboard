import Foundation

#if canImport(UIKit)
  import UIKit
  public typealias PlatformImage = UIImage
#else
  import AppKit
  public typealias PlatformImage = NSImage
#endif

/// A language the code highlighter knows, named as highlight.js names it. A file's language comes from its name, a
/// Markdown fence's from its info word; `nil` from either means the text is shown unhighlighted.
public struct CodeLanguage: Hashable, Sendable {
  /// The highlight.js language name.
  public let name: String

  public init(name: String) {
    self.name = name
  }

  /// The language of a file from its name (a path is fine), `nil` for a name the highlighter has no grammar for.
  public static func forFileName(_ fileName: String) -> CodeLanguage? {
    let base = (fileName as NSString).lastPathComponent.lowercased()
    if let name = byFileName[base] { return CodeLanguage(name: name) }
    let ext = (base as NSString).pathExtension
    return byExtension[ext].map { CodeLanguage(name: $0) }
  }

  /// The language a Markdown fence's info word names: a highlight.js name, an alias or a file extension (`ts`, `rs`,
  /// `shell`), `nil` for an unknown word. Only the first word of the info string counts.
  public static func forFenceInfo(_ info: String) -> CodeLanguage? {
    guard let word = info.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "{" }).first?.lowercased()
    else { return nil }
    if let name = byExtension[word] { return CodeLanguage(name: name) }
    return known.contains(word) ? CodeLanguage(name: word) : nil
  }

  private static let byFileName: [String: String] = [
    "dockerfile": "dockerfile", "makefile": "makefile", "gnumakefile": "makefile", "cmakelists.txt": "cmake",
    "gemfile": "ruby", "rakefile": "ruby", "podfile": "ruby", "package.swift": "swift", ".bashrc": "bash",
    ".zshrc": "bash", ".profile": "bash", ".gitignore": "ini", ".env": "ini", "cargo.lock": "ini",
  ]

  private static let byExtension: [String: String] = [
    "swift": "swift", "rs": "rust", "ts": "typescript", "tsx": "typescript", "mts": "typescript",
    "cts": "typescript", "js": "javascript", "jsx": "javascript", "mjs": "javascript", "cjs": "javascript",
    "json": "json", "jsonc": "json", "json5": "json", "py": "python", "pyi": "python", "rb": "ruby",
    "go": "go", "java": "java", "kt": "kotlin", "kts": "kotlin", "c": "c", "h": "c", "cc": "cpp", "cpp": "cpp",
    "cxx": "cpp", "hpp": "cpp", "hh": "cpp", "m": "objectivec", "mm": "objectivec", "cs": "csharp",
    "php": "php", "sh": "bash", "bash": "bash", "zsh": "bash", "fish": "bash", "shell": "bash", "ps1": "powershell",
    "html": "xml", "htm": "xml", "xml": "xml", "svg": "xml", "plist": "xml", "xhtml": "xml", "css": "css",
    "scss": "scss", "sass": "scss", "less": "less", "md": "markdown", "markdown": "markdown", "yaml": "yaml",
    "yml": "yaml", "toml": "ini", "ini": "ini", "conf": "ini", "cfg": "ini", "sql": "sql", "lua": "lua",
    "pl": "perl", "pm": "perl", "r": "r", "dart": "dart", "scala": "scala", "sc": "scala", "ex": "elixir",
    "exs": "elixir", "erl": "erlang", "hs": "haskell", "clj": "clojure", "vue": "xml", "svelte": "xml",
    "gradle": "gradle", "groovy": "groovy", "tf": "ini", "proto": "protobuf", "graphql": "graphql",
    "gql": "graphql", "diff": "diff", "patch": "diff", "dockerfile": "dockerfile", "mk": "makefile",
    "cmake": "cmake", "zig": "zig", "nim": "nim", "jl": "julia", "vim": "vim", "tex": "latex", "bat": "dos",
    "cmd": "dos", "asm": "x86asm", "s": "armasm", "v": "verilog", "wasm": "wasm", "txt": "plaintext",
  ]

  /// The highlight.js names a fence may use as they are, beyond the extensions above.
  private static let known: Set<String> = [
    "swift", "rust", "typescript", "javascript", "python", "ruby", "go", "java", "kotlin", "c", "cpp", "csharp",
    "objectivec", "php", "bash", "powershell", "xml", "css", "scss", "less", "markdown", "yaml", "ini", "sql",
    "lua", "perl", "r", "dart", "scala", "elixir", "erlang", "haskell", "clojure", "json", "diff", "dockerfile",
    "makefile", "cmake", "gradle", "groovy", "protobuf", "graphql", "latex", "plaintext", "zig", "nim", "julia",
  ]
}

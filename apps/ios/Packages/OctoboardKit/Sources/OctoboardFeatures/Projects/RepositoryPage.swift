import Foundation

/// Match the desktop repositoryLink rules. Never hand a raw Git remote to a browser.
struct RepositoryPage {
  enum Brand: String {
    case github = "GitHub"
    case gitlab = "GitLab"
    case bitbucket = "Bitbucket"

    var imageName: String { "repository-" + rawValue.lowercased() }
  }

  let brand: Brand?
  let title: String
  let url: URL

  init?(_ remote: String?) {
    guard let remote, !remote.contains("\\"), !remote.contains(where: \.isWhitespace),
      remote.rangeOfCharacter(from: .controlCharacters) == nil
    else { return nil }
    var address = remote
    if !remote.contains("://") {
      guard let match = remote.wholeMatch(of: /(?:[^\/@:]+@)?([a-zA-Z0-9.-]+):(.+)/),
        match.1.contains(".")
      else { return nil }
      address = "ssh://\(match.1)/\(match.2.drop(while: { $0 == "/" }))"
    }
    guard var parts = URLComponents(string: address), let scheme = parts.scheme?.lowercased(),
      let host = parts.host?.lowercased(), !host.isEmpty, parts.url != nil
    else { return nil }
    switch scheme {
    case "https", "http": break
    case "ssh", "git", "git+ssh", "ssh+git":
      parts.scheme = "https"
      parts.port = nil
    default: return nil
    }
    parts.user = nil
    parts.password = nil
    parts.query = nil
    parts.fragment = nil
    var path = parts.percentEncodedPath
    while path.last == "/" { path.removeLast() }
    if path.lowercased().hasSuffix(".git") { path.removeLast(4) }
    guard path.count > 1 else { return nil }
    parts.percentEncodedPath = path
    guard let url = parts.url else { return nil }
    self.url = url
    brand = ["github.com": Brand.github, "gitlab.com": .gitlab, "bitbucket.org": .bitbucket][host]
    title = brand?.rawValue ?? host
  }
}

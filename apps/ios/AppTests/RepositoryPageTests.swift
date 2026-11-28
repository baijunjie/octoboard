import Testing
import UIKit

@testable import OctoboardFeatures

@Suite struct RepositoryPageTests {
  @Test func hostingMarks() {
    for brand in [RepositoryPage.Brand.github, .gitlab, .bitbucket] {
      #expect(UIImage(named: brand.imageName) != nil)
    }
  }

  @Test func networkRemotes() {
    for remote in [
      "https://user:secret@github.com/org/project.git?token=secret#main",
      "git@github.com:/org/project.git", "git://github.com:9418/org/project.git",
      "ssh://git@github.com:2222/org/project.git/",
    ] {
      let page = RepositoryPage(remote)
      #expect(page?.url.absoluteString == "https://github.com/org/project")
      #expect(page?.title == "GitHub")
      #expect(page?.brand == .github)
    }
    #expect(
      RepositoryPage("http://example.org:8080/team/app.git")?.url.absoluteString == "http://example.org:8080/team/app")
  }

  @Test func onlyExactHostsUseProviderNames() {
    let group = RepositoryPage("git+ssh://git@gitlab.com:2222/group/subgroup/app.git")
    #expect(group?.title == "GitLab")
    #expect(group?.url.absoluteString == "https://gitlab.com/group/subgroup/app")
    let team = RepositoryPage("git@bitbucket.org:team/app.git")
    #expect(team?.title == "Bitbucket")
    #expect(team?.url.absoluteString == "https://bitbucket.org/team/app")
    let other = RepositoryPage("https://github.com.evil.example/team/app.git")
    #expect(other?.brand == nil)
    #expect(other?.title == "github.com.evil.example")
    #expect(other?.url.absoluteString == "https://github.com.evil.example/team/app")
  }

  @Test func invalidRemotes() {
    #expect(RepositoryPage(nil) == nil)
    for value in [
      "", "https://github.com", "https://github.com/a/\u{0}repo", "https://github.com/a/\u{7f}repo",
      "C:/repo", "file:///repo", "localhost:repo", "javascript:alert(1)", "https://github.com/",
      "https://git hub.com/a", "https://github.com\\@evil.example/app", "/repo", "ssh://%zz/repo",
    ] {
      #expect(RepositoryPage(value) == nil)
    }
  }
}

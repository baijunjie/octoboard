import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The passive Git summary shares the project disclosure target.
struct ProjectBadge: View {
  let badge: GitBadgeModel
  let iconSize: CGFloat

  @Environment(\.localizer) private var l

  var body: some View {
    if badge.glyph != .failed || badge.branch != nil || badge.ahead > 0 || badge.behind > 0 {
      HStack(spacing: 4) {
        glyph
          .frame(width: iconSize, height: iconSize)
          .padding(.trailing, SidebarProjectRow.iconSpacing - 4)
        if let branch = badge.branch {
          SidebarText(branch)
            .environment(\.layoutDirection, .leftToRight)
        } else if badge.noCommitsYet {
          Text(verbatim: l.shared("sidebar.git.noCommitsYet"))
            .fixedSize(horizontal: false, vertical: true)
        }
        if badge.ahead > 0 {
          HStack(spacing: 2) {
            LucideIcon.arrowUp.view(size: 12)
            Text(verbatim: l.number(badge.ahead)).font(.caption2)
          }.fixedSize()
        }
        if badge.behind > 0 {
          HStack(spacing: 2) {
            LucideIcon.arrowDown.view(size: 12)
            Text(verbatim: l.number(badge.behind)).font(.caption2)
          }.fixedSize()
        }
      }
      .font(.caption)
      .foregroundStyle(SemanticForeground.muted.color)
      .accessibilityHidden(true)
    }
  }

  @ViewBuilder
  private var glyph: some View {
    switch badge.glyph {
    case .branch: Image(lucide: .gitBranch).resizable()
    case .detached: Image(lucide: .gitCommitHorizontal).resizable()
    case .checking: Image(lucide: .refreshCw).resizable()
    case .working:
      LoadingIndicator.inline(size: 16, relativeTo: .subheadline, tint: SemanticForeground.muted.color)
    case .failed: Color.clear
    }
  }

  static func label(_ badge: GitBadgeModel, _ l: Localizer) -> String {
    var phrases: [String] = []
    if let phrase = badge.phrase {
      phrases.append(phrase.branch.map { l.shared(phrase.key, l.isolated($0)) } ?? l.shared(phrase.key))
    }
    if badge.ahead > 0 { phrases.append(l.shared("sidebar.git.ahead", badge.ahead)) }
    if badge.behind > 0 { phrases.append(l.shared("sidebar.git.behind", badge.behind)) }
    // Phrases of the interface's language, joined in its list form: not values, so not isolated.
    return ListWording.joined(phrases, locale: l.locale)
  }
}

/// A failed Git check opens its reason and recovery actions independently of project disclosure.
struct ProjectGitFailureButton: View {
  let client: DeviceClient
  let project: ControlOutput.Project
  let badge: GitBadgeModel
  private(set) var columns = SidebarIconColumns()

  @Environment(\.localizer) private var l
  @Environment(\.openURL) private var openURL
  @State private var showingFailure = false
  @State private var checking = false

  var body: some View {
    Button {
      showingFailure = true
    } label: {
      LucideIcon.circleAlert.view(size: 18)
        .foregroundStyle(SemanticForeground.dangerMark.color)
        .frame(width: columns.width, height: touchTargetSide)
        .padding(.leading, columns.menuOverhang)
        .padding(.trailing, project.pinned ? columns.menuOverhang : 0)
        .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityLabel(l.shared("sidebar.git.failed"))
    .popover(isPresented: $showingFailure) { failureDetails }
  }

  @ViewBuilder
  private var failureDetails: some View {
    if GitRetry.isGitMissing(badge.failureCode) {
      gitMissingDetails
    } else {
      VStack(alignment: .leading, spacing: 8) {
        Text(verbatim: l.shared("sidebar.git.failed.reason"))
        Text(verbatim: l.shared("sidebar.git.failed.remedy"))
        if let failure = badge.failure {
          Text(verbatim: failure).font(.caption.monospaced()).textSelection(.enabled)
        }
      }
      .padding()
      .frame(minWidth: 240, idealWidth: 320)
      .popoverContent()
    }
  }

  /// A missing `git`: the sentence and remedy of `binary_not_found`, then the link to Git's download page and Try
  /// again, which closes the popover and has the daemon check the project once more.
  private var gitMissingDetails: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(verbatim: l.shared("daemon.binary_not_found.git", l.isolated("PATH")))
      Text(verbatim: l.shared("error.recovery.installGit", l.isolated("PATH")))
      HStack {
        Spacer(minLength: 0)
        Button(l.shared("error.recovery.installGit.action")) { openURL(GitRetry.downloadURL) }
          .buttonStyle(.bordered)
        Button(l.shared("error.tryAgain")) {
          showingFailure = false
          tryAgain()
        }
        .buttonStyle(.bordered)
        .disabled(checking)
      }
    }
    .padding()
    .frame(minWidth: 240, idealWidth: 320)
    .popoverContent()
  }

  /// Has the daemon check the project once more, looking for a `git` installed since. A check that ends without finding
  /// it is announced to assistive technology, the mark that comes back being the answer; a request that fails is an
  /// error alert.
  private func tryAgain() {
    let client = client, project = project.id, l = l
    checking = true
    Task {
      defer { checking = false }
      do {
        let reply = try await client.request(GitRetry.request(project))
        if GitRetry.isStillMissing(reply) {
          AccessibilityNotification.Announcement(l.shared("sidebar.git.failed")).post()
        }
      } catch RequestError.daemon(let error) {
        client.report(error, title: l.shared("sidebar.git.checkFailedTitle"))
      } catch {
      }
    }
  }
}

import OctoboardClient
import OctoboardProtocol

/// The toast a daemon's notice about a session is shown as (the desktop's `Toasts`): titled with where the session is,
/// the notice's words under it.
@MainActor
enum NoticeToast {
  /// The toast of `notice` about `session`, worded with `l`; untitled where `store` no longer holds the session.
  static func make(_ notice: DaemonError, session: String, store: DeviceStore, l: Localizer) -> Toast {
    Toast(
      kind: notice.code, title: store.sessions[session].map { location($0, store: store, l: l) },
      message: l.sentence(notice), session: session)
  }

  /// Where `session` is, as the desktop titles a toast about it (`sessionLocationPhrase`): its project's name standing
  /// alone, or the workspace whose hub session it is.
  static func location(_ session: ControlOutput.Session, store: DeviceStore, l: Localizer) -> String {
    l.sessionLocation(SessionLocation.of(session, workspaces: store.workspaces, projects: store.projects))
  }
}

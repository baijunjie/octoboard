import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Putting a session on screen, whichever control asked: the sidebar's rows and the archive view.
@MainActor
enum SessionSelection {
  /// Selects `session`: the selection, the right pane and the archive view follow it
  /// (`NavigationState.selectSession`). An interrupted session is resumed by selecting it unless `resume` is off, or an
  /// account switch holds it, which relaunches it; an archived one only shows its history and is reopened on request.
  static func select(
    _ session: ControlOutput.Session, client: DeviceClient, navigation: Binding<NavigationState>,
    localizer l: Localizer, resume: Bool = true
  ) {
    navigation.wrappedValue.selectSession(session)
    if resume && session.status == .interrupted && session.switchingAccount != true {
      requestResume(session, client: client, localizer: l)
    }
  }

  /// Resumes `session`, holding it as resuming until the daemon answers (`SessionHolds`); a refusal is shown under the
  /// title the desktop window gives it. Returns whether the daemon accepted it.
  @discardableResult
  static func resume(_ session: ControlOutput.Session, client: DeviceClient, localizer l: Localizer) async -> Bool {
    let request = SessionActionRequests.resume(session)
    return await SessionHolds.of(client).resuming(session.id) {
      await client.performAndWait(request.body, failureTitle: l.shared(request.failureTitleKey))
    }
  }

  /// Resumes `session` like `resume(_:client:localizer:)`, without waiting for the answer.
  static func requestResume(_ session: ControlOutput.Session, client: DeviceClient, localizer l: Localizer) {
    Task { await resume(session, client: client, localizer: l) }
  }

  /// Deletes a session never used, once at a time. `confirmed`: it went through its confirmation, whose failure keeps
  /// the title naming that step.
  static func deleteUnused(
    _ session: ControlOutput.Session, client: DeviceClient, localizer l: Localizer, confirmed: Bool = false
  ) {
    let request = SessionActionRequests.deleteUnused(session)
    let title = l.shared(request.failureTitleKey)
    Task {
      await ConfirmedActions.of(client).run(.deleteSession(session.id)) {
        await client.performAndWait(request.body, failureTitle: title, keepTitle: confirmed)
      }
    }
  }

  /// Sends `request`, showing a refusal under the title the desktop window gives it.
  static func send(_ request: SessionRequest, client: DeviceClient, localizer l: Localizer) {
    client.perform(request.body, failureTitle: l.shared(request.failureTitleKey))
  }
}

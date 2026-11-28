import OctoboardClient
import OctoboardProtocol
import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// The actions of a session, as a session row's context menu and wherever else a session's actions are offered. Which
/// items show and which are disabled is `SessionMenuModel`'s; nothing that opens something on the daemon's machine (the
/// agent's own app, a system terminal) is offered. The dialogs that change a running session come from
/// `SessionChangeDialogs`, and every confirmation from `SessionActionDialogs`.
struct SessionMenu: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Binding var navigation: NavigationState
  /// Whether the menu is of a console session's own card in its focus mode, which has no Pin / Unpin.
  var isOwnCard = false

  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.toasts) private var toasts

  var body: some View {
    let model = SessionMenuModel(
      session: session, store: client.store, selected: navigation.selectedSession == session.id,
      inFocusMode: navigation.currentFocus != nil, isOwnCard: isOwnCard)
    if model.isArchived {
      archivedItems(model)
    } else {
      liveItems(model)
    }
  }

  // MARK: Items

  @ViewBuilder
  private func archivedItems(_ model: SessionMenuModel) -> some View {
    Button {
      SessionSelection.select(session, client: client, navigation: $navigation, localizer: l, resume: false)
      SessionSelection.requestResume(session, client: client, localizer: l)
    } label: {
      Label(l.shared("sidebar.session.reopen"), systemImage: "arrow.counterclockwise")
    }
    Divider()
    copyID
    Divider()
    removal(model)
  }

  @ViewBuilder
  private func liveItems(_ model: SessionMenuModel) -> some View {
    Button {
      SessionSelection.send(SessionActionRequests.lock(session, !model.locked), client: client, localizer: l)
    } label: {
      Label(
        l.shared(model.locked ? "sidebar.session.unlock" : "sidebar.session.lock"),
        systemImage: model.locked ? "lock.open" : "lock")
    }
    if model.offersPin {
      Button {
        SessionSelection.send(SessionActionRequests.pin(session, !model.pinned), client: client, localizer: l)
      } label: {
        Label(l.shared(model.pinned ? "sidebar.unpin" : "sidebar.pin"), systemImage: model.pinned ? "pin.slash" : "pin")
      }
    }
    if let target = model.focusTarget {
      Button {
        navigation.enterFocus(target)
      } label: {
        Label(l.shared("sidebar.focus.enter"), systemImage: "scope")
      }
    }
    if let viewArchive = model.viewArchive {
      Button {
        navigation.openArchive(.consoleSession(session.id))
      } label: {
        Label(l.shared("sidebar.project.archive"), systemImage: "archivebox")
      }
      .disabled(!viewArchive.isEnabled)
    }
    if ConsoleSessionPalette.offersColour(session) {
      Divider()
      SessionColourMenu(client: client, session: session)
    }
    Divider()
    copyID
    Divider()
    if let changeModel = model.changeModel {
      Button {
        sheets?.present(SessionChangeDialogs.changeModel(client: client, session: session))
      } label: {
        Label(l.shared("sidebar.session.changeModel"), systemImage: "cpu")
      }
      .disabled(!changeModel.isEnabled)
    }
    if model.offersSwitchAccount {
      Button {
        sheets?.present(SessionChangeDialogs.switchAccount(client: client, session: session))
      } label: {
        Label(l.shared("sidebar.session.switchAccount"), systemImage: "arrow.left.arrow.right")
      }
    }
    if let handoff = model.handoff {
      ReasonedMenuButton(
        title: l.shared("sidebar.session.handoff"), systemImage: "arrowshape.turn.up.forward", reason: reason(handoff)
      ) {
        sheets?.present(SessionChangeDialogs.handoff(client: client, session: session, navigation: $navigation))
      }
    }
    if let bind = model.bind { bindMenu(bind) }
    if let unbind = model.unbind {
      Button {
        sheets?.present(SessionActionDialogs.unbind(client: client, session: session))
      } label: {
        Label(l.shared("sidebar.session.unbind"), systemImage: "link")
      }
      .disabled(!unbind.isEnabled)
    }
    Divider()
    Button {
      sheets?.present(SessionActionDialogs.rename(client: client, session: session))
    } label: {
      Label(l.shared("sidebar.session.rename"), systemImage: "pencil")
    }
    Divider()
    removal(model)
  }

  /// Bind to: the sessions this one can be bound to, the console sessions and the project coordinators under their own
  /// headings, choosing one binds at once; a disabled item saying so when there is none.
  @ViewBuilder
  private func bindMenu(_ bind: SessionMenuModel.BindItem) -> some View {
    if bind.owners.isEmpty {
      Button {
      } label: {
        Label(l.shared("sidebar.session.bindNone"), systemImage: "link")
      }
      .disabled(true)
    } else {
      Menu {
        if !bind.owners.console.isEmpty {
          Section(l.shared("sidebar.session.bindConsoleSessions")) {
            ForEach(bind.owners.console, id: \.id) { ownerButton($0) }
          }
        }
        if !bind.owners.project.isEmpty {
          Section(l.shared("sidebar.session.bindProjectSessions")) {
            ForEach(bind.owners.project, id: \.id) { ownerButton($0) }
          }
        }
      } label: {
        Label(l.shared("sidebar.session.bind"), systemImage: "link.badge.plus")
      }
      .disabled(!bind.item.isEnabled)
    }
  }

  private func ownerButton(_ owner: ControlOutput.Session) -> some View {
    let agent = client.store.provider(owner.agent)?.label ?? owner.agent
    return Button {
      SessionSelection.send(SessionActionRequests.bind(session, to: owner), client: client, localizer: l)
    } label: {
      Text(verbatim: SessionFormat.title(owner))
    }
    .accessibilityLabel(
      l.shared("sidebar.session.bindOwnerName", l.isolated(SessionFormat.title(owner)), l.isolated(agent)))
  }

  private var copyID: some View {
    Button {
      #if canImport(UIKit)
        UIPasteboard.general.string = session.id
      #endif
      toasts?.show(kind: "sidebar.session.idCopied", l.shared("sidebar.session.idCopied"))
    } label: {
      Label(l.shared("sidebar.session.copyId"), systemImage: "doc.on.doc")
    }
  }

  /// Archive, or Delete for a session that is archived or never used; disabled, saying so, while it is locked.
  @ViewBuilder
  private func removal(_ model: SessionMenuModel) -> some View {
    switch model.removal {
    case .delete:
      ReasonedMenuButton(
        title: l.shared("sidebar.session.delete"), systemImage: "trash", role: .destructive,
        reason: reason(model.removalItem), action: delete)
    case .archive:
      ReasonedMenuButton(
        title: l.shared("sidebar.session.archive"), systemImage: "archivebox", reason: reason(model.removalItem)
      ) {
        SessionArchiveFlow.archive(session, client: client, sheets: sheets, localizer: l)
      }
    }
  }

  /// Deleting a session never used goes at once, the daemon checking that atomically; any other asks first.
  private func delete() {
    let hasBound = SessionRules.hasBoundSessions(client.store.sessions.values, owner: session.id)
    if SessionRules.isUnused(session, hasBoundSessions: hasBound) {
      SessionSelection.send(SessionActionRequests.deleteUnused(session), client: client, localizer: l)
    } else {
      sheets?.present(SessionActionDialogs.delete(client: client, session: session))
    }
  }

  /// Why `item` is disabled, in words; nil while it is enabled. A disabled item with no words for its reason says
  /// none, but is disabled all the same (an empty reason).
  private func reason(_ item: SessionMenuModel.Item) -> String? {
    guard !item.isEnabled else { return nil }
    return item.disabledReasonKey.flatMap { $0.isEmpty ? nil : l.shared($0) } ?? ""
  }
}

import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The actions of a session, as a session row's context menu and wherever else a session's actions are offered. Which
/// items show and which are disabled is `SessionMenuModel`'s; nothing that opens something on the daemon's machine (the
/// agent's own app, a system terminal) is offered. The dialogs that change a running session come from
/// `SessionChangeDialogs`, and every confirmation from `SessionActionDialogs`.
struct SessionMenu: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Binding var navigation: NavigationState
  /// The session to ask about unbinding, which its row presents (`confirmingUnbind`).
  @Binding var unbinding: ControlOutput.Session?
  @Environment(\.localizer) private var l
  @Environment(\.sheets) private var sheets
  @Environment(\.toasts) private var toasts

  var body: some View {
    let model = SessionMenuModel(session: session, store: client.store)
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
      Label(l.shared("sidebar.session.reopen"), lucide: .rotateCcw)
    }
    Divider()
    copyID
    Divider()
    removal(model)
  }

  @ViewBuilder
  private func liveItems(_ model: SessionMenuModel) -> some View {
    markButton(.lock(!model.locked))
    if model.offersPin { markButton(.pin(!model.pinned)) }
    if ConsoleSessionPalette.offersColour(session) {
      Divider()
      SessionColourMenu(client: client, session: session)
    }
    Divider()
    copyID
    if let changeModel = model.changeModel {
      Divider()
      Button {
        sheets?.present(SessionChangeDialogs.changeModel(client: client, session: session))
      } label: {
        Label(l.shared("sidebar.session.changeModel"), lucide: .cpu)
      }
      .disabled(!changeModel.isEnabled)
    }
    if model.offersSwitchAccount {
      Button {
        sheets?.present(SessionChangeDialogs.switchAccount(client: client, session: session))
      } label: {
        Label(l.shared("sidebar.session.switchAccount"), lucide: .arrowLeftRight)
      }
    }
    if let handoff = model.handoff {
      ReasonedMenuButton(
        title: l.shared("sidebar.session.handoff"), lucide: .forward, reason: reason(handoff)
      ) {
        sheets?.present(SessionChangeDialogs.handoff(client: client, session: session, navigation: $navigation))
      }
    }
    if let bind = model.bind { bindMenu(bind) }
    if let unbind = model.unbind {
      Button {
        unbinding = session
      } label: {
        Label(l.shared("sidebar.session.unbind"), lucide: .unlink)
      }
      .disabled(!unbind.isEnabled || ConfirmedActions.of(client).isRunning(.unbind(session: session.id)))
    }
    Divider()
    Button {
      sheets?.present(SessionActionDialogs.rename(client: client, session: session))
    } label: {
      Label(l.shared("sidebar.session.rename"), lucide: .pencil)
    }
    Divider()
    removal(model)
  }

  /// Bind to: the sessions this one can be bound to, the console sessions and the project coordinators under their own
  /// headings. The submenu explains an empty list, and the action is disabled while a session is busy.
  @ViewBuilder
  private func bindMenu(_ bind: SessionMenuModel.BindItem) -> some View {
    Menu {
      if bind.owners.isEmpty {
        Button(l.shared("sidebar.session.bindNone")) {}
          .disabled(true)
      }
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
      Label(l.shared("sidebar.session.bind"), lucide: .link)
    }
    .disabled(!bind.item.isEnabled)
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
      copyToPasteboard(session.id)
      toasts?.success(kind: "sidebar.session.idCopied", l.shared("sidebar.session.idCopied"))
    } label: {
      Label(l.shared("sidebar.session.copyId"), lucide: .copy)
    }
  }

  private func markButton(_ action: SessionMarkAction) -> some View {
    Button {
      action.perform(on: session.id, client: client, localizer: l)
    } label: {
      Label(l.shared(action.titleKey), lucide: action.symbol)
    }
  }

  /// Archive, or Delete for a session that is archived or never used; disabled, saying so, while it is locked.
  private func removal(_ model: SessionMenuModel) -> some View {
    let action = model.removal
    return ReasonedMenuButton(
      title: l.shared(action.titleKey), lucide: action.symbol, role: action == .delete ? .destructive : nil,
      reason: reason(model.removalItem)
    ) {
      action.perform(on: session.id, client: client, sheets: sheets, localizer: l)
    }
    .disabled(ConfirmedActions.of(client).isRunning(.deleteSession(session.id)))
  }

  /// Why `item` is disabled, in words; nil while it is enabled. A disabled item with no words for its reason says
  /// none, but is disabled all the same (an empty reason).
  private func reason(_ item: SessionMenuModel.Item) -> String? {
    guard !item.isEnabled else { return nil }
    return item.disabledReasonKey.flatMap { $0.isEmpty ? nil : l.shared($0) } ?? ""
  }
}

import OctoboardClient
import OctoboardProtocol
import SwiftUI

// The fields the connector editor and the plugin server editor share, ported from the desktop window's
// `connectorFields.tsx`: when to pick each kind of value, the sign-in with OAuth, what is wrong with an entry's name,
// a part's heading, and a secret's value.

/// Brings a field with a problem into view and says the problem, prefixed by the field's name (`label`), as the desktop
/// moves focus to the first invalid field.
@MainActor
func showProblem(anchor: String, label: String, message: String, proxy: ScrollViewProxy, _ l: Localizer) {
  withAnimation(motion()) { proxy.scrollTo(anchor, anchor: .center) }
  AccessibilityNotification.Announcement(l.shared("session.context.entry", label, message)).post()
}

/// What is wrong with the name of an environment variable (`header` false) or a request header.
enum EntryProblemWords {
  @MainActor
  static func text(_ problem: ConnectorDraft.EntryProblem, header: Bool, _ l: Localizer) -> String {
    switch problem {
    case .nameRequired: l.shared("settings.extensions.connector.entry.nameRequired")
    case .nameRepeated: l.shared("settings.extensions.connector.entry.nameRepeated")
    case .nameInvalid:
      l.shared(
        header
          ? "settings.extensions.connector.entry.headerInvalid" : "settings.extensions.connector.entry.variableInvalid")
    }
  }
}

/// When to pick each of `kinds` of value, as the desktop's "?" says it (`ValuesHelpBody`): a lead line where there is
/// one, for headers (`header`) how a header's value is sent, then each kind with its note.
struct ValuesHelp: View {
  var header: Bool
  var kinds: [ConnectorValueKind] = ConnectorValueKind.allCases
  var lead: String?
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if let lead { Text(verbatim: lead) }
      if header {
        Text(
          verbatim: l.shared(
            "settings.extensions.connector.headersNote", l.isolated("Bearer <token>"), l.isolated("Authorization")))
      }
      ForEach(kinds, id: \.self) { kind in
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: l.shared(kind.labelKey)).fontWeight(.semibold)
          Text(verbatim: note(kind))
        }
        .accessibilityElement(children: .combine)
      }
    }
  }

  /// The line that says when to pick the kind of value `kind`.
  private func note(_ kind: ConnectorValueKind) -> String {
    guard kind == .env else { return l.shared("\(kind.labelKey).description") }
    return l.shared(
      "settings.extensions.connector.kind.env.description", l.isolated("${NAME}"),
      l.isolated(header ? "Bearer ${API_TOKEN}" : "${LOG_LEVEL}"))
  }
}

/// A part's heading, with a warning mark while something in it needs attention, said with the heading.
struct PartHeading: View {
  var title: String
  var attention: Bool
  @Environment(\.localizer) private var l

  var body: some View {
    HStack(spacing: 4) {
      Text(verbatim: title)
      if attention {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
          .accessibilityLabel(l.shared("configuration.import.tab.attentionTip"))
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }
}

/// A remote server's sign-in with OAuth: the switch, held off with the reason it cannot be used (`unavailable`);
/// while on, a `notice` where there is one, the client ID and, once one is typed, its secret. At its foot, the reason it
/// is unavailable, else what it does while on (`onDescription`) or off, the `extraHelp`, and while on what the client
/// ID is for. Under the `heading` where there is one, marked while it needs `attention`.
struct OAuthSection: View {
  @Binding var on: Bool
  @Binding var clientId: String
  @Binding var clientSecret: ConnectorEntry
  var unavailable: String?
  var onDescription: String
  var extraHelp: [String] = []
  var notice: String?
  var heading: String?
  var attention = false
  @Environment(\.localizer) private var l

  var body: some View {
    let on = on && unavailable == nil
    Section {
      Toggle(isOn: $on) {
        Text(verbatim: l.shared("settings.extensions.connector.oauth.title"))
      }
      .disabled(unavailable != nil)
      if on, let notice {
        Text(verbatim: notice).font(.footnote).foregroundStyle(.orange)
      }
      if on {
        let label = l.shared("settings.extensions.connector.oauth.clientId")
        LabeledContent {
          TextField(
            label, text: $clientId,
            prompt: Text(verbatim: l.shared("settings.extensions.connector.oauth.clientIdPlaceholder"))
          )
          .multilineTextAlignment(.trailing)
          .font(.body.monospaced())
          .environment(\.layoutDirection, .leftToRight)
          .fieldName(label)
          .plainTextInput()
        } label: {
          Text(verbatim: label).accessibilityHidden(true)
        }
        if !clientId.isEmpty {
          SecretValue(
            label: l.shared("settings.extensions.connector.oauth.clientSecret"),
            valueLabel: l.shared("settings.extensions.connector.oauth.clientSecret"),
            newValueLabel: l.shared("settings.extensions.connector.oauth.newClientSecret"),
            entry: $clientSecret)
        }
      }
    } header: {
      if let heading { PartHeading(title: heading, attention: attention) }
    } footer: {
      VStack(alignment: .leading, spacing: 4) {
        if let unavailable {
          Text(verbatim: unavailable)
        } else {
          Text(verbatim: on ? onDescription : l.shared("settings.extensions.connector.oauth.description.off"))
          ForEach(extraHelp, id: \.self) { Text(verbatim: $0) }
          if on { Text(verbatim: l.shared("settings.extensions.connector.oauth.clientIdDescription")) }
        }
      }
    }
  }
}

/// A secret's value: one the connector keeps reads as set, with Clear and Replace; Replace gives a field for the new
/// value, with Keep current to leave the stored one. Without one kept (never stored, cleared, or its entry renamed), a
/// field for its value, which left blank makes a secret that is not set. Each of the three buttons goes as it is pressed,
/// so VoiceOver is moved on to the field that takes its place, or back to Replace from Keep current.
struct SecretValue: View {
  var label: String
  var valueLabel: String
  var newValueLabel: String
  @Binding var entry: ConnectorEntry
  @Environment(\.localizer) private var l
  @AccessibilityFocusState private var focus: Focus?

  private enum Focus: Hashable {
    case field, replace
  }

  var body: some View {
    if entry.holdsStored, !entry.replacing {
      LabeledContent {
        SoftBadge(l.shared("settings.extensions.connector.secret.set"), tint: .green)
      } label: {
        Text(verbatim: label)
      }
      .accessibilityElement(children: .combine)
      HStack {
        Button {
          entry.clear()
          move(to: .field)
        } label: {
          Text(verbatim: l.shared("settings.extensions.connector.secret.clear")).touchTarget()
        }
        Button {
          entry.replace(true)
          move(to: .field)
        } label: {
          Text(verbatim: l.shared("settings.extensions.connector.secret.replace")).touchTarget()
        }
        .accessibilityFocused($focus, equals: .replace)
      }
      .buttonStyle(.bordered)
    } else {
      let held = entry.holdsStored
      LabeledContent {
        SecureField(
          held ? newValueLabel : valueLabel, text: $entry.text,
          prompt: Text(
            verbatim: l.shared(
              held
                ? "settings.extensions.connector.secret.keepsCurrent" : "settings.extensions.connector.secret.notSet"))
        )
        .multilineTextAlignment(.trailing)
        .environment(\.layoutDirection, .leftToRight)
        .fieldName(held ? newValueLabel : valueLabel)
        .accessibilityFocused($focus, equals: .field)
      } label: {
        Text(verbatim: held ? newValueLabel : valueLabel).accessibilityHidden(true)
      }
      if held {
        Button {
          entry.replace(false)
          move(to: .replace)
        } label: {
          Text(verbatim: l.shared("settings.extensions.connector.secret.keep")).touchTarget()
        }
      }
    }
  }

  /// Moves VoiceOver to `target` once it is laid out in place of the pressed button.
  private func move(to target: Focus) {
    DispatchQueue.main.async { focus = target }
  }
}

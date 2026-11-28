import OctoboardClient
import OctoboardProtocol
import SwiftUI

extension DeviceClient {
  /// Sends `body` and returns its reply; a refusal the daemon words by its code is put in `failure`, titled `title`,
  /// with the remedy `recovery` names for it (`DialogFailure.recovery`), and returns nil, after `onRefusal` has seen
  /// the refusal (a form waiting out a `write_conflict` notes it there). A request the dropped connection lost is not
  /// reported: the fresh snapshot shows what became of it.
  @MainActor
  func submit(
    _ body: ControlInput.RequestBody, title: String, localizer l: Localizer, failure: Binding<DialogFailure?>,
    recovery: (DaemonError) -> String? = { _ in nil }, onRefusal: (DaemonError) -> Void = { _ in }
  ) async -> ControlOutput.Event? {
    do {
      return try await request(body)
    } catch RequestError.daemon(let error) {
      onRefusal(error)
      failure.wrappedValue = DialogFailure(title: title, error: error, recovery: recovery(error))
      return nil
    } catch {
      return nil
    }
  }
}

/// A form row that is a labelled text field whose text direction is fixed left to right, as paths and URLs are.
struct PathField: View {
  @Environment(\.localizer) private var l
  var label: String
  @Binding var text: String
  var prompt: String = ""
  var isDisabled = false
  /// Takes no edits while the form's request is out, keeping its focus (`LockableText`).
  var isReadOnly = false

  var body: some View {
    LockableText(text: $text, locked: isReadOnly) { field in
      TextField(label, text: field, prompt: Text(verbatim: prompt))
        .fieldName(label)
        .plainTextInput()
        .environment(\.layoutDirection, field.wrappedValue.isEmpty ? l.layoutDirection : .leftToRight)
        .disabled(isDisabled)
    }
  }
}

/// The tags of a project as a list that can be added to and removed from.
struct TagsField: View {
  var title: String
  var addPrompt: String
  var emptyPrompt: String
  @Binding var tags: [String]
  var isDisabled = false
  /// Takes no edits while the form's request is out, keeping its focus (`LockableText`).
  var isReadOnly = false
  @State private var entry = ""

  var body: some View {
    Section(title) {
      ForEach(tags, id: \.self) { tag in
        Text(verbatim: tag)
      }
      .onDelete { tags.remove(atOffsets: $0) }
      .deleteDisabled(isReadOnly)
      LockableText(text: $entry, locked: isReadOnly) { field in
        TextField(title, text: field, prompt: Text(verbatim: tags.isEmpty ? emptyPrompt : addPrompt))
          .fieldName(title)
          .onSubmit(add)
          .submitLabel(.done)
          .disabled(isDisabled)
      }
      .onChange(of: entry) { _, new in
        if new.hasSuffix(",") {
          entry = String(new.dropLast())
          add()
        }
      }
    }
  }

  private func add() {
    guard !isReadOnly else { return }
    let tag = entry.trimmingCharacters(in: .whitespacesAndNewlines)
    entry = ""
    guard !tag.isEmpty, !tags.contains(where: { $0.caseInsensitiveCompare(tag) == .orderedSame }) else { return }
    tags.append(tag)
  }
}

/// A localized agent picker over `choices`, labelled by what the daemon serves for each.
struct AgentPicker<Extra: View>: View {
  var title: String
  var choices: [DialogAgents.Choice]
  var providers: [ControlOutput.ProviderInfo]
  @Binding var selection: String
  @ViewBuilder var extra: () -> Extra
  @Environment(\.localizer) private var l

  var body: some View {
    LabeledPicker(selection: $selection) {
      extra()
      ForEach(choices) { choice in
        AgentBadgeLabel(agent: choice.id, providers: providers).option(l).tag(choice.id)
      }
    } label: {
      Text(verbatim: title)
    }
  }
}

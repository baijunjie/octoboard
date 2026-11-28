import OctoboardClient
import OctoboardProtocol
import SwiftUI
import UniformTypeIdentifiers

/// Creates connectors from MCP JSON, ported from the desktop window's `ImportMcpJsonDialog.tsx`, in two steps. First the
/// JSON: pasted, or read from a file chosen on this device into the same field. Read asks the daemon what it holds
/// without storing anything; text that is no MCP JSON, or holds no servers, says so under the field. Then every server
/// it holds, a row each checked when chosen (every server that can be created, at first) with what it reaches; one that
/// would be skipped is marked Skipped and cannot be chosen, saying why. Create creates the chosen ones one after another;
/// a refusal stops there as an alert, and the list is read again, so what was created reads as taken. Back returns to
/// the JSON, kept.
struct ImportMcpJsonSheet: View {
  let client: DeviceClient
  var onCreated: (Int) -> Void
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @State private var text = ""
  @State private var servers: [ControlOutput.ParsedMcpServer]?
  @State private var chosen: Set<String> = []
  @State private var textError: String?
  @State private var busy = false
  @State private var failure: DialogFailure?
  @State private var choosingFile = false

  private static let example =
    "{\n  \"mcpServers\": {\n    \"github\": { \"command\": \"npx\", \"args\": [\"-y\", \"@modelcontextprotocol/server-github\"] }\n  }\n}"

  var body: some View {
    let count = servers.map { McpJsonImport.picked($0, chosen: chosen).count } ?? 0
    NavigationStack {
      Form {
        if let servers {
          parsed(servers)
        } else {
          Section {
            TextField(
              l.shared("settings.extensions.mcpJson.textLabel"), text: $text,
              prompt: Text(verbatim: l.shared("common.example", Self.example)), axis: .vertical
            )
            .lineLimit(8...20)
            .font(.callout.monospaced())
            .environment(\.layoutDirection, .leftToRight)
            .fieldName(l.shared("settings.extensions.mcpJson.textLabel"))
            .plainTextInput()
            .onChange(of: text) { textError = nil }
            Button {
              choosingFile = true
            } label: {
              Label(l.shared("settings.extensions.mcpJson.chooseFile"), systemImage: "doc.badge.arrow.up")
            }
          } header: {
            Text(verbatim: l.shared("settings.extensions.mcpJson.textLabel"))
          } footer: {
            VStack(alignment: .leading, spacing: 4) {
              if let textError { FormError(text: textError) }
              Text(verbatim: l.shared("settings.extensions.mcpJson.textDescription"))
            }
          }
        }
      }
      .disabled(busy)
      .navigationTitle(Text(verbatim: l.shared("settings.extensions.mcpJson.title")))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          if servers != nil {
            Button(l.shared("settings.extensions.mcpJson.back")) { servers = nil }.disabled(busy)
          } else {
            Button(l.shared("common.cancel"), action: onClose).disabled(busy)
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          if servers != nil {
            Button(action: create) {
              Text(verbatim: l.shared("settings.extensions.mcpJson.create", count)).pendingLabel(busy)
            }
            .disabled(busy || count == 0)
          } else {
            Button(action: read) {
              Text(verbatim: l.shared("settings.extensions.mcpJson.read")).pendingLabel(busy)
            }
            .disabled(busy)
          }
        }
      }
    }
    .fileImporter(isPresented: $choosingFile, allowedContentTypes: [.json, .plainText]) { result in
      pick(result)
    }
    .interactiveDismissDisabled(busy)
    .dialogFailure($failure)
  }

  @ViewBuilder
  private func parsed(_ servers: [ControlOutput.ParsedMcpServer]) -> some View {
    let skipped = servers.filter { !McpJsonImport.creatable($0) }.count
    Section {
      Text(verbatim: l.shared("settings.extensions.mcpJson.intro", servers.count))
      if skipped > 0 {
        Text(verbatim: l.shared("settings.extensions.mcpJson.skippedNote", skipped)).foregroundStyle(.secondary)
      }
    }
    Section {
      ForEach(Array(servers.enumerated()), id: \.offset) { _, server in
        row(server)
      }
    } header: {
      Text(verbatim: l.shared("settings.extensions.mcpJson.list"))
    }
  }

  private func row(_ server: ControlOutput.ParsedMcpServer) -> some View {
    let usable = McpJsonImport.creatable(server)
    let selected = usable && chosen.contains(server.name)
    let known = server.server.map(ConnectorWords.isKnown) ?? false
    return Button {
      if selected { chosen.remove(server.name) } else { chosen.insert(server.name) }
    } label: {
      HStack(alignment: .top, spacing: 10) {
        Image(systemName: selected ? "checkmark.circle.fill" : "circle")
          .foregroundStyle(usable ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 3) {
          WrappingBadges(name: server.name) {
            if known, let local = server.server.flatMap(ConnectorWords.isLocal) {
              SoftBadge(
                l.shared(
                  local ? "settings.extensions.connector.badge.local" : "settings.extensions.connector.badge.remote"),
                style: .bordered)
            }
            if !usable { SoftBadge(l.shared("settings.extensions.mcpJson.skipped"), tint: .orange) }
          }
          .foregroundStyle(.primary)
          if known, let definition = server.server {
            Text(verbatim: ConnectorWords.target(definition))
              .font(.footnote.monospaced())
              .foregroundStyle(.secondary)
              .environment(\.layoutDirection, .leftToRight)
          }
          if !usable { Footnote(text: skipText(server.skip)) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(!usable)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func skipText(_ skip: ControlOutput.McpJsonSkip?) -> String {
    let worded = McpJsonImport.skipKey(skip)
    if let field = worded.field { return l.shared(worded.key, l.isolated(field)) }
    return l.shared(worded.key)
  }

  private func read() {
    guard !busy else { return }
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      textError = l.shared("settings.extensions.mcpJson.textRequired")
      return
    }
    textError = nil
    busy = true
    Task {
      do {
        try await parse()
      } catch {
        failure = l.failure(error, title: l.shared("settings.extensions.mcpJson.readFailedTitle"))
      }
      busy = false
    }
  }

  /// Asks the daemon what the text holds; text that is no MCP JSON or holds no server says so under the field.
  private func parse() async throws(RequestError) {
    do {
      guard case .mcpJsonParsed(let reply) = try await client.request(.parseMcpJson(.init(text: text))) else { return }
      guard !reply.servers.isEmpty else {
        textError = l.shared("settings.extensions.mcpJson.none")
        servers = nil
        return
      }
      servers = reply.servers
      chosen = McpJsonImport.initiallyChosen(reply.servers)
    } catch {
      guard McpJsonImport.isInvalid(error) else { throw error }
      textError = l.shared("settings.extensions.mcpJson.invalid", l.isolated("mcpServers"))
      servers = nil
    }
  }

  private func create() {
    guard !busy, let servers else { return }
    let picked = McpJsonImport.picked(servers, chosen: chosen)
    busy = true
    Task {
      let outcome = await McpJsonImport.create(picked, client: client)
      if let error = outcome.failure {
        // What was created is now taken: read the list again, so it says so.
        if outcome.created > 0 { try? await parse() }
        failure = l.failure(error, title: l.shared("settings.extensions.mcpJson.createFailedTitle"))
        busy = false
        return
      }
      busy = false
      onCreated(outcome.created)
    }
  }

  private func pick(_ result: Result<URL, any Error>) {
    do {
      let url = try result.get()
      let scoped = url.startAccessingSecurityScopedResource()
      defer { if scoped { url.stopAccessingSecurityScopedResource() } }
      text = try String(contentsOf: url, encoding: .utf8)
      textError = nil
    } catch {
      // Worded as the app words a file it could not read (Configuration's import): what to check, then the system's
      // own words.
      failure = DialogFailure(
        title: l.shared("settings.extensions.mcpJson.fileFailedTitle"),
        message: [l.shared("error.recovery.fileRead"), error.localizedDescription].joined(separator: "\n\n"))
    }
  }
}

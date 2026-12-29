import Observation
import OctoboardClient
import OctoboardProtocol
import SwiftUI
import UniformTypeIdentifiers

/// Each written answer uses the composer's editor and chip format, with no connection to the session's message draft.
struct QuestionEditor: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  @Binding var draft: QuestionDraft
  /// The field it answers. A choice's note and written answer are two fields with one `key`.
  let field: String
  let key: String
  let name: String
  let placeholder: String
  let rows: Int
  @Binding var lastEditor: String?
  @Binding var quoteTarget: String?
  let reveal: AnswerReveal
  @Environment(\.localizer) private var l
  @Environment(\.isEnabled) private var enabled
  @ScaledMetric(relativeTo: .body) private var lineHeight: CGFloat = 22
  @AccessibilityFocusState private var editorFocus: Bool
  @State private var focused = false
  @State private var caret: Int?
  private final class Placement {
    var insert: (@MainActor (String) -> Bool)?
  }
  @State private var placement = Placement()
  @State private var history = 0
  @State private var opened: ComposerAttachment?

  private var capabilities: ComposerCapabilities { .of(session, in: client.store) }
  private var attachments: [ComposerAttachment] { draft.attachments[key] ?? [] }
  private var text: Binding<String> {
    Binding(get: { draft[text: key] }, set: { if enabled { draft[text: key] = $0 } })
  }
  private var request: SessionComposer.Request {
    { [client] body throws(RequestError) in try await client.request(body) }
  }

  var body: some View {
    ComposerCard(
      lineHeight: lineHeight,
      attach: ComposerAttachControl(
        capabilities: capabilities, attachImage: { attachImage($0, $1) }, attachFile: { attachFile($0) },
        attachLibraryItem: { item in
          guard enabled else { return }
          let upload = SessionComposer(session: session.id, slots: DeviceTerminals.of(client).uploadSlots)
          upload.attachLibraryItem(item, capabilities: capabilities, request: request, failed: failed)
          place(upload)
        },
        unreadableImage: unreadable),
      focused: focused,
      dismissEditor: {
        focused = false
        editorFocus = true
      }, pastedImage: pastedImage
    ) {
      editor
    } trailing: {
      Spacer(minLength: 0)
    }
    .answerCard(field, reveal)
    .environment(\.terminalShortcutToggle, nil)
    .onChange(of: enabled) { if !enabled { focused = false } }
    .onChange(of: focused) {
      if focused {
        lastEditor = key
        reveal.writing = field
        reveal.follow()
      } else if reveal.writing == field {
        reveal.writing = nil
      }
    }
    .onChange(of: draft[text: key]) { if focused { reveal.follow() } }
    // A quoted answer may first appear when the form scrolls it into view.
    .onChange(of: quoteTarget, initial: true) {
      if quoteTarget == key {
        focused = true
        quoteTarget = nil
      }
    }
    .toastSheet(item: $opened) { file in
      if let path = file.path {
        NavigationStack {
          FileViewerScreen(
            client: client, target: FileTarget(project: session.projectId ?? "", path: path, linkedPath: path)
          )
          .toolbar {
            ToolbarItem(placement: .cancellationAction) { CloseButton { opened = nil } }
          }
        }
        .environment(\.viewerSelection, nil)
      }
    }
  }

  private var editor: some View {
    ComposerEditor(
      draft: text, attachments: attachments, placeholder: placeholder, name: name, maxLines: max(12, rows),
      history: history,
      focused: $focused, caretRequest: $caret,
      sessionTitle: { id in client.store.sessions[id].map(SessionFormat.title) },
      uploadStatus: status, onOpen: { opened = $0 },
      onRemove: remove,
      onCopy: { ComposerClip.of($0, attachments: attachments, device: client.id, host: session.hostId) },
      onPaste: paste, onPasteImage: capabilities.canAttachImages ? pastedImage : nil, readOnly: !enabled,
      onPlacer: { placement.insert = $0 }, client: client, session: session, answerKey: key
    )
    .frame(minHeight: lineHeight * CGFloat(rows), alignment: .topLeading)
    .accessibilityFocused($editorFocus)
    .contentShape(Rectangle())
    .simultaneousGesture(TapGesture().onEnded { focused = true })
    .onDrop(of: [.image, .fileURL], isTargeted: nil) { providers in
      guard enabled, capabilities.canAttachImages else { return false }
      for provider in providers {
        if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
          loadImage(provider)
        } else if capabilities.canAttachFiles {
          _ = provider.loadDataRepresentation(for: .fileURL) { data, _ in
            guard let data, let url = URL(dataRepresentation: data, relativeTo: nil), url.isFileURL else { return }
            Task { @MainActor in attachFile(url, trailingSpace: false) }
          }
        }
      }
      return true
    }
  }

  private func loadImage(_ provider: NSItemProvider) {
    _ = provider.loadDataRepresentation(for: .image) { data, _ in
      Task { @MainActor in
        if let data { attachImage(data, .png, trailingSpace: false) } else { unreadable() }
      }
    }
  }

  private func status(_ file: ComposerAttachment) -> String? {
    switch file.state {
    case .waiting: l.app("composer.attachment.waiting")
    case .uploading:
      l.app(
        "composer.attachment.progress", file.fraction.formatted(.percent.precision(.fractionLength(0)).locale(l.locale))
      )
    case .ready: nil
    }
  }

  private func remove(_ id: UUID) {
    history += 1
    text.wrappedValue = ComposerDraft.removingAttachment(id, from: text.wrappedValue, attachments: attachments)
    draft.attachments[key]?.removeAll { $0.id == id }
  }

  private func paste(_ clip: ComposerClip) -> String? {
    let holder = SessionComposer(session: session.id)
    holder.restoreQuestionAttachments(attachments)
    let pasted = holder.adopt(clip, device: client.id, host: session.hostId, capabilities: capabilities)
    if pasted != nil { draft.attachments[key] = holder.attachments }
    return pasted
  }

  private func failed(_ error: DaemonError) { client.report(error, title: l.shared("terminal.dropFileFailedTitle")) }
  private func unreadable() { failed(SessionComposer.unreadable(ComposerBar.imageName(nil))) }

  private func pastedImage(_ data: Data?) {
    guard let data else { return unreadable() }
    attachImage(data, .png)
  }

  private func attachImage(_ data: Data, _ conversion: ImageConversion, trailingSpace: Bool = true) {
    guard let bytes = ImageConversion.prepared(data, converting: conversion) else { return unreadable() }
    let format = PastedImage.format(of: bytes)
    attach(
      DataAttachmentSource(bytes), name: ComposerBar.imageName(format), format: format, trailingSpace: trailingSpace)
  }

  private func attachFile(_ url: URL, trailingSpace: Bool = true) {
    guard let file = try? FileAttachmentSource(url: url) else {
      return failed(SessionComposer.unreadable(url.lastPathComponent))
    }
    let head = (try? file.read(offset: 0, count: 12)) ?? Data()
    attach(file, name: url.lastPathComponent, format: PastedImage.format(of: head), trailingSpace: trailingSpace)
  }

  /// Hold one upload until completion, sharing the device's slots. Only its own chip changes as progress arrives,
  /// even if the page closed and another editor has since opened on this draft.
  private func attach(
    _ source: sending any AttachmentSource, name: String, format: PastedImage.Format?, trailingSpace: Bool = true
  ) {
    guard enabled else { return }
    let upload = SessionComposer(session: session.id, slots: DeviceTerminals.of(client).uploadSlots)
    upload.attach(
      source, name: name, imageFormat: format, trailingSpace: trailingSpace, capabilities: capabilities,
      request: request,
      failed: failed)
    place(upload)
  }

  private func place(_ upload: SessionComposer) {
    guard let file = upload.attachments.first else { return }
    draft.attachments[key, default: []].append(file)
    if let insert = placement.insert {
      let addedSpace = insert(upload.draft)
      if let index = attachments.firstIndex(where: { $0.id == file.id }) {
        draft.attachments[key]?[index].addedSpace = addedSpace
      }
    } else {
      text.wrappedValue += upload.draft
    }
    observe(upload, id: file.id)
  }

  private func observe(_ upload: SessionComposer, id: UUID) {
    guard let index = attachments.firstIndex(where: { $0.id == id }) else {
      upload.discard()
      return
    }
    guard var file = upload.attachments.first else { return remove(id) }
    file.addedSpace = attachments[index].addedSpace
    if attachments[index] != file { draft.attachments[key]?[index] = file }
    guard file.path == nil else { return }
    withObservationTracking {
      _ = upload.attachments
    } onChange: {
      Task { @MainActor in observe(upload, id: id) }
    }
  }
}

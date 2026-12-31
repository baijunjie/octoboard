import Foundation
import Observation
import OctoboardProtocol

/// What a dialog on screen says and offers, as it is lent to the external applications that act for the user.
public struct ClientDialogContent: Equatable, Sendable {
  public struct Button: Equatable, Sendable {
    public var label: String
    /// Nil for a button that is never offered, such as one that opens a page.
    public var effect: ControlInput.ClientDialogEffect?
    public var isEnabled: Bool

    public init(label: String, effect: ControlInput.ClientDialogEffect?, isEnabled: Bool = true) {
      self.label = label
      self.effect = effect
      self.isEnabled = isEnabled
    }
  }

  public var title: String
  public var message: String?
  /// The dialog can be confirmed only on the device: only its dismissing buttons are offered.
  public var localOnly: Bool
  /// What the dialog is about where its text may not tell: not sent, and a change of it is a new dialog.
  public var subject: String
  public var buttons: [Button]

  public init(
    title: String, message: String? = nil, localOnly: Bool = false, subject: String = "", buttons: [Button]
  ) {
    self.title = title
    self.message = message
    self.localOnly = localOnly
    self.subject = subject
    self.buttons = buttons
  }

  /// The positions of the buttons an application may press.
  fileprivate var offered: [Int] {
    buttons.indices.filter { index in
      let button = buttons[index]
      guard let effect = button.effect, button.isEnabled, !button.label.isEmpty else { return false }
      return !localOnly || effect == .dismiss
    }
  }
}

/// The dialogs one device's screens have up, published to its daemon so that an application acting for the user can
/// read and answer them (`publish_client_dialog`). A dialog is published under a new id whenever what it says or
/// offers changes, so an answer never lands on text its author did not read, and again on each new connection, the
/// daemon's entries ending with the connection. A failure to publish says nothing and leaves the dialog as it is.
@MainActor
@Observable
public final class ClientDialogs {
  /// The daemon's limits, the texts' in UTF-8 bytes.
  static let maxPublished = 16
  static let maxChoices = 8
  static let maxTitle = 2048
  static let maxMessage = 32 * 1024
  static let maxLabel = 1024
  static let maxClient = 200

  private struct Shown {
    var content: ClientDialogContent
    var client: String
    var perform: @MainActor (Int) -> Void
    var published: (id: String, connection: Int)?
  }

  /// Counts the answers taken. The daemon drops a dialog as it is answered, so what shows one reports it again when
  /// this changes, which publishes a dialog still up under a new id.
  public private(set) var answers = 0

  @ObservationIgnored private var shown: [UUID: Shown] = [:]
  /// The connection whose daemon predates the request.
  @ObservationIgnored private var refusedConnection: Int?
  @ObservationIgnored private weak var device: DeviceClient?
  /// The last request sent. Each waits for the one before it to be answered: sent from tasks of their own they could
  /// pass each other, and a withdrawal that arrived before its publication would leave the dialog published.
  @ObservationIgnored private var sending: Task<Void, Never>?
  /// The ids published and not withdrawn since, of the last connection one went out on.
  @ObservationIgnored private var sent: (connection: Int, ids: Set<String>) = (0, [])

  private static let registry = PerDevice { ClientDialogs($0) }

  public static func of(_ client: DeviceClient) -> ClientDialogs { registry.of(client) }

  init(_ device: DeviceClient) {
    self.device = device
    _ = device.addObserver { [weak self] event in
      switch event {
      // The client counts the connection as up only once it has handled the snapshot.
      case .snapshot: Task { self?.publishAll() }
      case .clientDialogAnswered(let answer): self?.answered(answer.dialog, choice: answer.choice)
      default: break
      }
    }
  }

  /// Takes the dialog `key` as it now stands on screen, `client` naming this app. `perform` presses the button at a
  /// position of `content.buttons` as a tap does.
  public func show(
    _ key: UUID, _ content: ClientDialogContent, client: String, perform: @escaping @MainActor (Int) -> Void
  ) {
    var entry = shown[key] ?? Shown(content: content, client: client, perform: perform)
    if entry.content != content {
      withdraw(entry.published)
      entry.published = nil
    }
    entry.content = content
    entry.perform = perform
    shown[key] = entry
    publish(key)
  }

  /// Takes back the dialog `key`, which is off the screen.
  public func hide(_ key: UUID) {
    withdraw(shown.removeValue(forKey: key)?.published)
  }

  private func publishAll() {
    for key in shown.keys { publish(key) }
  }

  private func publish(_ key: UUID) {
    guard let device, device.isConnected, let connection = device.snapshotConnection, refusedConnection != connection,
      let entry = shown[key], entry.published?.connection != connection, !entry.content.title.isEmpty,
      shown.values.count(where: { $0.published?.connection == connection }) < Self.maxPublished
    else { return }
    let id = UUID().uuidString.lowercased()
    shown[key]?.published = (id, connection)
    let content = entry.content
    let choices = content.offered.prefix(Self.maxChoices).compactMap { index in
      content.buttons[index].effect.map {
        ControlInput.ClientDialogChoice(
          id: String(index), label: Self.truncated(content.buttons[index].label, to: Self.maxLabel), effect: $0)
      }
    }
    send(
      .publishClientDialog(
        .init(
          dialog: id, client: Self.truncated(entry.client, to: Self.maxClient),
          title: Self.truncated(content.title, to: Self.maxTitle),
          message: content.message.map { Self.truncated($0, to: Self.maxMessage) }, localOnly: content.localOnly,
          choices: choices)), on: connection)
  }

  private func withdraw(_ published: (id: String, connection: Int)?) {
    // An entry of an earlier connection went with it.
    guard let published, published.connection == device?.snapshotConnection, published.connection != refusedConnection
    else { return }
    send(.withdrawClientDialog(.init(dialog: published.id)), on: published.connection)
  }

  private func send(_ body: ControlInput.RequestBody, on connection: Int) {
    sending = Task { [previous = sending] in
      await previous?.value
      guard let device, device.snapshotConnection == connection, refusedConnection != connection,
        takeTurn(body, on: connection)
      else { return }
      do {
        _ = try await device.request(body)
      } catch RequestError.daemon(let error) where Self.isUnknownRequest(error) {
        refusedConnection = connection
      } catch {
        // The dialog stays answerable on the device.
      }
    }
  }

  /// Whether `body`, whose turn has come, still has something to say: not the publication of a dialog since changed
  /// or gone, nor the withdrawal of one that was never sent.
  private func takeTurn(_ body: ControlInput.RequestBody, on connection: Int) -> Bool {
    switch body {
    case .publishClientDialog(let publication):
      guard shown.values.contains(where: { $0.published?.id == publication.dialog }) else { return false }
      if sent.connection != connection { sent = (connection, []) }
      sent.ids.insert(publication.dialog)
      return true
    case .withdrawClientDialog(let withdrawal):
      return sent.ids.remove(withdrawal.dialog) != nil
    default:
      return true
    }
  }

  /// Whether a daemon refused the publication as a request it does not know, which alone stops publishing until the
  /// next connection; a dialog it rejects for what it holds says nothing of the next one.
  private static func isUnknownRequest(_ error: DaemonError) -> Bool {
    error.code == "unreadable_request"
      && error.params["detail"]?.contains("unknown variant `publish_client_dialog`") == true
  }

  /// Presses the button an application chose, if the dialog still stands as published; ids of other clients and of
  /// dialogs since gone or changed match nothing.
  private func answered(_ dialog: String, choice: String) {
    guard let device, let found = shown.first(where: { $0.value.published?.id == dialog }),
      let published = found.value.published
    else { return }
    let entry = found.value
    shown[found.key]?.published = nil
    answers += 1
    guard device.isConnected, published.connection == device.snapshotConnection, let index = Int(choice),
      entry.content.offered.contains(index)
    else { return }
    entry.perform(index)
  }

  /// `text` cut to `bytes` of UTF-8 at a character boundary.
  static func truncated(_ text: String, to bytes: Int) -> String {
    guard text.utf8.count > bytes else { return text }
    var size = 0
    var end = text.startIndex
    for index in text.indices {
      size += text[index].utf8.count
      if size > bytes { break }
      end = text.index(after: index)
    }
    return String(text[..<end])
  }
}

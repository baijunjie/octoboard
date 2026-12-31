import Foundation
import OctoboardProtocol
import Testing

@testable import OctoboardClient

private typealias F = ProtocolFixtures

/// A dialog with a dismissing and a destroying button.
private func removal(
  message: String? = "Remove api?", localOnly: Bool = false, subject: String = "", confirmable: Bool = true
) -> ClientDialogContent {
  ClientDialogContent(
    title: "Remove", message: message, localOnly: localOnly, subject: subject,
    buttons: [
      .init(label: "Cancel", effect: .dismiss), .init(label: "Docs", effect: nil),
      .init(label: "Remove", effect: .destroy, isEnabled: confirmable),
    ])
}

/// What a button press records.
@MainActor
private final class Presses {
  var indices: [Int] = []
}

@MainActor
private func daemon() async -> (DeviceClient, ScriptedLink) {
  await connectedDaemon { request, connection in
    if let id = request.id { connection.deliver(F.ack(id: id)) }
  }
}

/// The publications sent over `connection`, the current one by default.
private func published(
  _ link: ScriptedLink, over connection: ScriptedConnection? = nil
) -> [ControlInput.RequestBody.PublishClientDialog] {
  (connection ?? link.current)?.sent.compactMap { request in
    if case .publishClientDialog(let dialog) = request.body { dialog } else { nil }
  } ?? []
}

private func withdrawn(_ link: ScriptedLink) -> [String] {
  link.current?.sent.compactMap { request in
    if case .withdrawClientDialog(let gone) = request.body { gone.dialog } else { nil }
  } ?? []
}

/// Answers the last request the daemon was sent.
private func acknowledgeLast(_ link: ScriptedLink) {
  link.current?.deliver(F.ack(id: link.current?.sent.last?.id))
}

private func answer(_ link: ScriptedLink, _ dialog: String, _ choice: String) {
  link.current?.deliver(F.frame(["type": "client_dialog_answered", "dialog": dialog, "choice": choice]))
}

/// What an application reads and answers of the dialogs a device's screens have up (`publish_client_dialog`).
@MainActor
@Suite(.timeLimit(.minutes(1))) struct ClientDialogsTests {
  @Test func aDialogIsPublishedWithTheButtonsThatCanBePressed() async {
    let (client, link) = await daemon()
    defer { client.stop() }
    ClientDialogs.of(client).show(UUID(), removal(), client: "iPad app") { _ in }
    await eventually { published(link).count == 1 }
    let dialog = published(link)[0]
    #expect(dialog.client == "iPad app")
    #expect(dialog.title == "Remove")
    #expect(dialog.message == "Remove api?")
    #expect(dialog.choices.map(\.label) == ["Cancel", "Remove"])
    #expect(dialog.choices.map(\.effect) == [.dismiss, .destroy])
  }

  @Test func aDisabledButtonOrOneOfTheDeviceAloneIsNotOffered() async {
    let (client, link) = await daemon()
    defer { client.stop() }
    ClientDialogs.of(client).show(UUID(), removal(confirmable: false), client: "iPhone app") { _ in }
    await eventually { published(link).count == 1 }
    ClientDialogs.of(client).show(UUID(), removal(localOnly: true), client: "iPhone app") { _ in }
    await eventually { published(link).count == 2 }
    #expect(published(link).map { $0.choices.map(\.label) } == [["Cancel"], ["Cancel"]])
    #expect(published(link)[1].localOnly == true)
  }

  @Test func anAnswerPressesTheButtonOnceAndADialogStillUpIsPublishedAgain() async {
    let (client, link) = await daemon()
    defer { client.stop() }
    let dialogs = ClientDialogs.of(client), key = UUID(), presses = Presses()
    let show = { dialogs.show(key, removal(), client: "iPhone app") { presses.indices.append($0) } }
    show()
    await eventually { published(link).count == 1 }
    let first = published(link)[0]
    answer(link, first.dialog, first.choices[1].id)
    answer(link, first.dialog, first.choices[1].id)
    await eventually { presses.indices == [2] }
    #expect(dialogs.answers == 1)

    // What shows the dialog reports it again, `answers` having changed.
    show()
    await eventually { published(link).count == 2 }
    let second = published(link)[1]
    #expect(second.dialog != first.dialog)
    answer(link, second.dialog, second.choices[0].id)
    await eventually { presses.indices == [2, 0] }
  }

  @Test func changedContentIsANewDialogAndTheOldAnswerIsIgnored() async {
    let (client, link) = await daemon()
    defer { client.stop() }
    let dialogs = ClientDialogs.of(client), key = UUID(), presses = Presses()
    let show = { (content: ClientDialogContent) in
      dialogs.show(key, content, client: "iPhone app") { presses.indices.append($0) }
    }
    show(removal())
    await eventually { published(link).count == 1 }
    let old = published(link)[0]
    // Saying the same again publishes nothing.
    show(removal())
    show(removal(message: "Remove web?"))
    await eventually { published(link).count == 2 && withdrawn(link) == [old.dialog] }
    let new = published(link)[1]
    #expect(new.dialog != old.dialog)

    // Another subject under the same words is a new dialog too.
    show(removal(message: "Remove web?", subject: "p2"))
    await eventually { published(link).count == 3 }
    let last = published(link)[2]
    #expect(last.dialog != new.dialog)

    answer(link, old.dialog, "2")
    answer(link, new.dialog, "2")
    answer(link, "another-device", "2")
    answer(link, last.dialog, "0")
    await eventually { presses.indices == [0] }
  }

  @Test func aButtonThatWasNotOfferedIsNotPressed() async {
    let (client, link) = await daemon()
    defer { client.stop() }
    let dialogs = ClientDialogs.of(client), presses = Presses()
    dialogs.show(UUID(), removal(confirmable: false), client: "iPhone app") { presses.indices.append($0) }
    await eventually { published(link).count == 1 }
    answer(link, published(link)[0].dialog, "2")
    await eventually { dialogs.answers == 1 }
    #expect(presses.indices.isEmpty)
  }

  @Test func aDialogOffTheScreenIsWithdrawnAndItsAnswerIgnored() async {
    let (client, link) = await daemon()
    defer { client.stop() }
    let dialogs = ClientDialogs.of(client), key = UUID(), presses = Presses()
    dialogs.show(key, removal(), client: "iPhone app") { presses.indices.append($0) }
    await eventually { published(link).count == 1 }
    let dialog = published(link)[0].dialog
    dialogs.hide(key)
    await eventually { withdrawn(link) == [dialog] }
    answer(link, dialog, "2")

    // A later answer, once handled, shows the earlier one was.
    dialogs.show(UUID(), removal(), client: "iPhone app") { presses.indices.append($0) }
    await eventually { published(link).count == 2 }
    answer(link, published(link)[1].dialog, "0")
    await eventually { presses.indices == [0] }
    #expect(dialogs.answers == 1)
  }

  @Test func whatIsUpIsPublishedAgainOnANewConnection() async {
    let (client, link) = await daemon()
    defer { client.stop() }
    let dialogs = ClientDialogs.of(client), presses = Presses()
    link.current?.end(nil)
    // Shown while there is no connection, or before one ended.
    dialogs.show(UUID(), removal(), client: "iPhone app") { presses.indices.append($0) }
    await eventually { link.connections.count == 2 && published(link).count == 1 }
    let first = published(link)[0]
    link.dropCurrent()
    await eventually { link.connections.count == 3 && published(link).count == 1 }
    let second = published(link)[0]
    #expect(second.dialog != first.dialog)
    answer(link, first.dialog, "2")
    answer(link, second.dialog, "0")
    await eventually { presses.indices == [0] }
  }

  @Test func aDaemonThatPredatesTheRequestIsLeftAloneWithoutAnAlert() async {
    let (client, link) = await connectedDaemon { request, connection in
      guard case .publishClientDialog = request.body else {
        if let id = request.id { connection.deliver(F.ack(id: id)) }
        return
      }
      let detail = "unknown variant `publish_client_dialog`, expected one of `ping`"
      connection.deliver(
        F.frame([
          "type": "error", "code": "unreadable_request", "message": detail, "params": ["detail": detail],
        ]))
    }
    defer { client.stop() }
    let dialogs = ClientDialogs.of(client)
    dialogs.show(UUID(), removal(), client: "iPhone app") { _ in }
    await eventually { published(link).count == 1 }
    // A later request's reply comes after the refusal, which has then been taken in.
    _ = try? await client.request(.listDir(.init(path: "/")))
    await afterQueuedWork()
    let key = UUID()
    dialogs.show(key, removal(), client: "iPhone app") { _ in }
    dialogs.hide(key)
    await afterQueuedWork()
    #expect(published(link).count == 1)
    #expect(withdrawn(link).isEmpty)
    #expect(!client.isShowingError)
  }

  @Test func aWithdrawalIsSentOnlyOnceItsPublicationIsAnswered() async {
    let (client, link) = await connectedDaemon { _, _ in }
    defer { client.stop() }
    let dialogs = ClientDialogs.of(client)
    let key = UUID()
    dialogs.show(key, removal(), client: "iPhone app") { _ in }
    await eventually { published(link).count == 1 }
    dialogs.hide(key)
    await afterQueuedWork()
    #expect(withdrawn(link).isEmpty)
    acknowledgeLast(link)
    await eventually { withdrawn(link) == published(link).map(\.dialog) }
  }

  @Test func aDialogChangedBehindAnUnansweredPublicationSendsOnlyItsLatestText() async {
    let (client, link) = await connectedDaemon { _, _ in }
    defer { client.stop() }
    let dialogs = ClientDialogs.of(client)
    let key = UUID()
    dialogs.show(key, removal(), client: "iPhone app") { _ in }
    await eventually { published(link).count == 1 }
    dialogs.show(key, removal(message: "Remove web?"), client: "iPhone app") { _ in }
    dialogs.show(key, removal(message: "Remove docs?"), client: "iPhone app") { _ in }
    acknowledgeLast(link)
    await eventually { withdrawn(link).count == 1 }
    acknowledgeLast(link)
    await eventually { published(link).count == 2 }
    acknowledgeLast(link)
    await afterQueuedWork()
    #expect(published(link).map(\.message) == ["Remove api?", "Remove docs?"])
    #expect(withdrawn(link) == [published(link)[0].dialog])
  }

  @Test func aPublicationLeftUnansweredByALostConnectionDoesNotHoldTheNextOne() async {
    let (client, link) = await connectedDaemon { _, _ in }
    defer { client.stop() }
    ClientDialogs.of(client).show(UUID(), removal(), client: "iPhone app") { _ in }
    await eventually { published(link).count == 1 }
    let first = link.current
    link.dropCurrent()
    await eventually { link.current !== first && published(link).count == 1 }
  }

  @Test func aRejectedDialogDoesNotStopTheNextOneBeingPublished() async {
    let (client, link) = await connectedDaemon { request, connection in
      guard case .publishClientDialog = request.body, let id = request.id else { return }
      connection.deliver(
        F.error(id: id, code: "client_dialog_refused", message: "Refused.", params: ["cause": "too_many"]))
    }
    defer { client.stop() }
    let dialogs = ClientDialogs.of(client)
    dialogs.show(UUID(), removal(), client: "iPhone app") { _ in }
    await eventually { published(link).count == 1 }
    await afterQueuedWork()
    dialogs.show(UUID(), removal(), client: "iPhone app") { _ in }
    await eventually { published(link).count == 2 }
    #expect(!client.isShowingError)
  }

  @Test func eachDaemonHearsOnlyOfItsOwnDialogs() async {
    let (one, oneLink) = await daemon()
    let (other, otherLink) = await daemon()
    defer {
      one.stop()
      other.stop()
    }
    let presses = Presses()
    ClientDialogs.of(one).show(UUID(), removal(), client: "iPhone app") { presses.indices.append($0) }
    await eventually { published(oneLink).count == 1 }
    let dialog = published(oneLink)[0].dialog
    #expect(published(otherLink).isEmpty)
    answer(otherLink, dialog, "2")
    answer(oneLink, dialog, "0")
    await eventually { presses.indices == [0] }
  }

  @Test func textIsCutToTheDaemonsLimitsAtACharacterBoundary() async {
    let (client, link) = await daemon()
    defer { client.stop() }
    // Three bytes a character, so neither limit falls between two.
    let long = String(repeating: "あ", count: 20_000)
    ClientDialogs.of(client).show(
      UUID(), ClientDialogContent(title: long, message: long, buttons: []), client: "iPhone app"
    ) { _ in }
    await eventually { published(link).count == 1 }
    #expect(published(link)[0].title == String(repeating: "あ", count: 682))
    #expect(published(link)[0].message == String(repeating: "あ", count: 10_922))
  }
}

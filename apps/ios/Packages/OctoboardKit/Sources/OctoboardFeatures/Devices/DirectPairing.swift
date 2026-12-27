import Foundation
import Observation
import OctoboardTransport

@MainActor @Observable final class DirectPairing {
  let saved: SavedDevices
  let client: any DirectClient
  let existing: Device?
  let ledger: DirectInvitations
  let kind: DirectDeviceKind
  let ssh: (DeviceDraft) -> Void
  let close: () -> Void
  var requested = false
  var scanning = false
  var pasting = false
  var invalidPaste = false
  var text = "" {
    didSet { invalidPaste = false; pastedAt = .now }
  }
  var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
  var acceptsPaste: Bool { !trimmed.isEmpty && work == nil }

  static func rescan(_ failure: DirectFailure) -> Bool {
    switch failure {
    case .expired, .spent, .invalid, .rejected, .cancelled, .revoked, .duplicate: true
    default: false
    }
  }
  var pastedAt = ContinuousClock.now
  var invitation: DirectInvitation?
  var target: DirectTarget?
  var pending: (any DirectProvisional)?
  var work: Task<Void, Never>?
  var expiry: Task<Void, Never>?
  var replacing: Device?
  var paired: Device?
  var uncertain = false
  var error: DirectFailure?

  init(
    saved: SavedDevices, client: any DirectClient, existing: Device?, ledger: DirectInvitations = .shared,
    kind: DirectDeviceKind, ssh: @escaping (DeviceDraft) -> Void, close: @escaping () -> Void,
    scanning: Bool = false, pasting: Bool = false
  ) {
    self.saved = saved
    self.client = client
    self.existing = existing
    self.ledger = ledger
    self.kind = kind
    self.ssh = ssh
    self.close = close
    self.scanning = scanning
    self.pasting = pasting
  }

  func interrupt(background: Bool = false) {
    if background && error != nil { text = ""; return }
    let sent = requested
    uncertain = pending != nil
    cancel()
    if sent { error = .cancelled } else if !background { close() }
    if background && !sent { target = nil; replacing = nil }
  }

  func cancel() {
    requested = false
    work?.cancel()
    expiry?.cancel()
    pending?.cancel()
    work = nil
    pending = nil
    invitation = nil
    text = ""
  }

  func inspect(_ input: String, at scanned: ContinuousClock.Instant) {
    guard work == nil else { return }
    let raw = pasting ? input.trimmingCharacters(in: .whitespacesAndNewlines) : input
    guard !raw.isEmpty else { return }
    invalidPaste = false
    scanning = false
    uncertain = false
    target = nil
    replacing = nil
    if existing == nil, let details = ConnectionDetails(raw) { text = ""; ssh(DeviceDraft(details)); return }
    work = Task {
      do {
        let checked = try await DirectInvitation.inspect(
          raw, client: client, ledger: ledger, scanned: scanned, pin: existing?.direct)
        try Task.checkCancellation()
        text = ""
        pasting = false
        guard saved.loadIfNeeded() else { throw DirectFailure.keyUnavailable }
        if let match = saved.devices.first(where: { $0.direct?.computer == checked.target.computer }) {
          guard existing == nil || existing?.id == match.id else { throw DirectFailure.duplicate }
          replacing = match
        }
        target = checked.target
        invitation = checked
        let deadline = checked.deadline
        expiry = Task {
          do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
          uncertain = pending != nil
          cancel()
          error = .expired
        }
      } catch {
        guard !Task.isCancelled else { return }
        let failure = error as? DirectFailure ?? .invalid
        if pasting && failure == .invalid {
          invalidPaste = true
        } else {
          text = ""
          pasting = false
          self.error = failure
        }
      }
      work = nil
    }
  }

  func request() {
    guard let invitation, work == nil else { return }
    if let selected = existing ?? replacing, saved.pairingRecord(selected) == nil {
      cancel()
      error = .deviceChanged
      return
    }
    requested = true
    self.invitation = nil
    work = Task {
      do {
        let result = try await invitation.start(
          name: saved.deviceName,
          kind: kind)
        guard !Task.isCancelled else { result.cancel(); return }
        wait(result, target: invitation.target, deadline: invitation.deadline)
      } catch {
        guard !Task.isCancelled else { return }
        requested = false
        expiry?.cancel()
        self.error = error as? DirectFailure ?? .internalError
        work = nil
      }
    }
  }

  private func wait(_ result: any DirectProvisional, target: DirectTarget, deadline: ContinuousClock.Instant) {
    pending = result
    work = Task {
      do {
        let (grant, session) = try await result.waitForApproval()
        paired = try await saved.finishPairing(
          grant, target: target, existing: existing ?? replacing, session: session, deadline: deadline)
      } catch {
        guard !Task.isCancelled else { return }
        let failure = error as? DirectFailure ?? .internalError
        self.error = failure
        uncertain = failure != .rejected
      }
      requested = false
      expiry?.cancel()
      pending = nil
      work = nil
    }
  }
}

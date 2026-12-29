import Foundation
import Observation
import OctoboardProtocol

/// One device's pending sets. A replaced set gets a fresh object so late replies and editor bindings
/// can never write into its successor. Only the collapse preference survives an app restart.
@Observable @MainActor
public final class QuestionStore {
  private let key: String
  private var collapsed: [String]
  private var pending: [String: PendingQuestions] = [:]

  init(device: String) {
    key = "collapsedQuestions.\(device)"
    collapsed = UserDefaults.standard.stringArray(forKey: key) ?? []
  }

  public func offered(_ session: ControlOutput.Session) -> PendingQuestions? {
    guard SessionStatuses.isLive(session.status), let entry = pending[session.id],
      entry.id == session.pendingQuestionSet?.id
    else { return nil }
    return entry
  }

  /// An editor can outlive its cover during an upload. Only forward progress for attachments
  /// the new set actually inherited, never text or an upload the user removed.
  public func edit(_ entry: PendingQuestions, draft: QuestionDraft) {
    guard entry.id == draft.set.id, let current = pending[entry.session] else { return }
    let before = entry.draft
    entry.draft = draft
    guard current !== entry, let before, before.attachments != draft.attachments,
      var target = current.draft ?? current.previous
    else { return }
    for (name, files) in before.attachments {
      guard var inherited = target.attachments[name] else { continue }
      for file in files where file.path == nil {
        guard let index = inherited.firstIndex(where: { $0.id == file.id }) else { continue }
        if let changed = draft.attachments[name]?.first(where: { $0.id == file.id }) {
          inherited[index] = changed
        } else {
          target[text: name] = ComposerDraft.removingAttachment(
            file.id, from: target[text: name], attachments: inherited)
          inherited.remove(at: index)
        }
      }
      target.attachments[name] = inherited
    }
    if current.draft == nil { current.previous = target } else { current.draft = target }
  }

  public func collapse(_ entry: PendingQuestions, _ value: Bool) {
    guard pending[entry.session] === entry else { return }
    entry.collapsed = value
    collapsed.removeAll { $0 == entry.id }
    if value { collapsed.append(entry.id) }
    collapsed = Array(collapsed.suffix(200))
    UserDefaults.standard.set(collapsed, forKey: key)
  }

  func apply(_ event: ControlOutput.Event, store: DeviceStore) {
    switch event {
    case .snapshot:
      pending = pending.filter { store.sessions[$0.key]?.pendingQuestionSet != nil }
      for session in store.sessions.values where session.pendingQuestionSet != nil { update(session) }
    case .sessionUpserted(let change): update(change.session)
    case .sessionOpened(let change): update(change.session)
    case .sessionDeleted(let deleted): pending[deleted.session] = nil
    default: break
    }
  }

  private func update(_ session: ControlOutput.Session) {
    let old = pending[session.id]
    guard let set = session.pendingQuestionSet else {
      if old != nil { pending[session.id] = nil }
      return
    }
    guard old?.id != set.id else { return }
    pending[session.id] = PendingQuestions(
      session: session.id, id: set.id, collapsed: collapsed.contains(set.id),
      previous: old?.id == set.supersedes ? (old?.draft ?? old?.previous) : nil)
  }
}

@Observable @MainActor
public final class PendingQuestions {
  public let session: String
  public let id: String
  public fileprivate(set) var collapsed: Bool
  public fileprivate(set) var draft: QuestionDraft?
  public private(set) var showingIssues = false
  public private(set) var loading = false
  public private(set) var sending = false
  public private(set) var loadFailure: RequestError?
  public private(set) var unreadable = false
  public var submitFailure: RequestError?
  fileprivate var previous: QuestionDraft?

  fileprivate init(session: String, id: String, collapsed: Bool, previous: QuestionDraft?) {
    self.session = session
    self.id = id
    self.collapsed = collapsed
    self.previous = previous
  }

  private func current(on client: DeviceClient) -> Bool {
    guard let record = client.store.sessions[session] else { return false }
    return client.questions.offered(record) === self
  }

  public func load(on client: DeviceClient) async {
    guard !loading, draft == nil, current(on: client) else { return }
    loading = true
    loadFailure = nil
    unreadable = false
    defer { loading = false }
    do {
      let event = try await client.request(.getQuestionSet(.init(session: session)))
      guard current(on: client) else { return }
      guard case .questionSet(let reply) = event, reply.session == session,
        let set = reply.questionSet, set.sessionId == session, set.id == id
      else {
        unreadable = true
        return
      }
      let next = QuestionDraft(set, previous: previous)
      guard next.currentPage != nil else {
        unreadable = true
        return
      }
      draft = next
      previous = nil
    } catch {
      loadFailure = error
    }
  }

  /// An ack leaves the controls locked until the session update removes this set. Never replay a write on reconnect.
  public func submit(on client: DeviceClient) async {
    guard !sending, let snapshot = draft, current(on: client) else { return }
    sending = true
    submitFailure = nil
    let checked = await snapshot.checkingPatterns()
    guard current(on: client), var latest = draft else {
      sending = false
      return
    }
    latest.mergeChecks(from: checked)
    showingIssues = true
    if let invalid = latest.firstInvalidPage { latest.pageIndex = invalid }
    draft = latest
    guard let body = latest.submission() else {
      sending = false
      return
    }
    do {
      _ = try await client.request(.submitQuestionSet(body))
    } catch {
      sending = false
      submitFailure = error
    }
  }
}

import Foundation
import OctoboardProtocol

/// Remote notifications' questions to a daemon, over its control connection ("Push bindings" in
/// `apps/daemon/PROTOCOL.md`). The protocol counts milliseconds where the app holds dates.
@MainActor
public final class DaemonRemoteHost: RemoteNotificationHost {
  public init() {}

  /// Nil for an environment this build does not know too, which is no service it could trust.
  public func capability(of client: DeviceClient) -> RemoteCapability? {
    guard let service = client.store.pushService,
      let environment = PushEnvironment(rawValue: service.environment.rawValue)
    else { return nil }
    return RemoteCapability(origin: service.origin, topic: service.topic, environment: environment)
  }

  public func pair(_ client: DeviceClient, installation: String) async throws(RemoteHostUnavailable) -> RemoteGrant {
    // A reply comes on the connection it was asked on, so the service named before asking is the one that paired.
    guard let capability = capability(of: client),
      case .pushBindingCreated(let reply) = try await ask(
        client, .createPushBinding(.init(installation: installation)))
    else { throw RemoteHostUnavailable() }
    return RemoteGrant(capability: capability, binding: reply.binding)
  }

  public func report(
    _ client: DeviceClient, binding: String, state: RelayBinding
  ) async throws(RemoteHostUnavailable) -> RemoteBindingState {
    guard let expiresAt = Int(exactly: (state.expiresAt.timeIntervalSince1970 * 1000).rounded()),
      expiresAt > 0, state.generation > 0, UInt32(exactly: state.generation) != nil
    else { throw RemoteHostUnavailable() }
    let reply = try await standing(
      client, binding,
      .updatePushBinding(.init(binding: binding, generation: state.generation, expiresAt: expiresAt)))
    return stateOfBinding(reply)
  }

  public func status(_ client: DeviceClient, binding: String) async throws(RemoteHostUnavailable) -> RemoteBindingState
  {
    let reply = try await standing(client, binding, .getPushBinding(.init(binding: binding)))
    return stateOfBinding(reply)
  }

  private func stateOfBinding(_ reply: ControlOutput.Event.PushBinding) -> RemoteBindingState {
    switch reply.state {
    case .active: return .active(ready: reply.sending == .ready)
    case .needsToken: return .needsToken
    case .revoking, .revoked, .expired: return .ended
    case .unknown: return .unknown
    // A report ends `pending`, so one answered with it says nothing either.
    case .pending, .unrecognized: return .unrecognized
    }
  }

  public func unbind(_ client: DeviceClient, binding: String) async throws(RemoteHostUnavailable) {
    _ = try await standing(client, binding, .revokePushBinding(.init(binding: binding)))
  }

  public func resolve(
    _ client: DeviceClient, alert: RemoteAlert
  ) async throws(RemoteHostUnavailable) -> RemoteTarget {
    guard
      case .pushOccurrence(let reply) = try await ask(
        client, .getPushOccurrence(.init(binding: alert.binding, occurrence: alert.occurrence))),
      reply.binding == alert.binding, reply.occurrence == alert.occurrence
    else { throw RemoteHostUnavailable() }
    switch reply.state {
    case .current, .over:
      if let session = reply.session { return .session(session) }
      if let task = reply.task { return .task(task) }
      return .unknown
    case .gone: return .gone
    case .unknown, .unrecognized: return .unknown
    }
  }

  private func standing(
    _ client: DeviceClient, _ binding: String, _ body: ControlInput.RequestBody
  ) async throws(RemoteHostUnavailable) -> ControlOutput.Event.PushBinding {
    guard case .pushBinding(let reply) = try await ask(client, body), reply.binding == binding else {
      throw RemoteHostUnavailable()
    }
    return reply
  }

  private func ask(
    _ client: DeviceClient, _ body: ControlInput.RequestBody
  ) async throws(RemoteHostUnavailable) -> ControlOutput.Event {
    guard capability(of: client) != nil else { throw RemoteHostUnavailable() }
    do {
      return try await client.request(body)
    } catch RequestError.daemon(let reason) where reason.code == "push_binding_unavailable" {
      throw RemoteHostUnavailable(retryAfter: reason.params["retry_after"].flatMap(Int.init))
    } catch {
      throw RemoteHostUnavailable()
    }
  }
}

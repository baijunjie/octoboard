import Foundation

/// Taking a device key back, as the desktop application does (`apps/desktop/src-tauri/src/remote/key_removal.rs`): the
/// line the key was added as is taken out of the host's authorized keys, over a connection made with the key itself,
/// and the private key is then deleted. That is done when a device is removed, pointed at another account or machine,
/// or its key turned off, and by the clean-up before uninstalling. For a device that signs in with its key, a host
/// that cannot be reached, refuses the key, or whose file does not hold the line holds none of these up: the private
/// key is deleted all the same, and the user is told which line stays on that host. A key kept for a device that no
/// longer signs in with it is deleted only once its line is known gone (or not where the key signs in from): one whose
/// host cannot be reached is kept, so that a later take-back can sign in with it.
public enum DeviceKeyRemoval {
  /// What became of the line a device key was added as on its host.
  public enum Line: Equatable, Sendable {
    /// No key was added for the device.
    case notInstalled
    /// The line was taken out of the host's file.
    case removed
    /// The line stays on the host, marked `mark`, in `file` where the app knows it: why it was not taken out.
    case leftOnHost(mark: String, file: String?, detail: String)
    /// The host's file may be incomplete: rewriting it failed, and so did putting its content back, which the host
    /// keeps in `copy`.
    case fileIncomplete(copy: String, detail: String)
  }

  /// What taking a device's key back came to: its line on the host, and whether the private key is left in the key
  /// store, with what the store said.
  public struct Outcome: Equatable, Sendable {
    public var line: Line
    public var privateKeyLeft: String?
    /// The private key was kept on purpose: its line may still be on a host that could not be reached, and only the
    /// key can sign in to take it out later.
    public var privateKeyKept: Bool

    public init(line: Line, privateKeyLeft: String? = nil, privateKeyKept: Bool = false) {
      self.line = line
      self.privateKeyLeft = privateKeyLeft
      self.privateKeyKept = privateKeyKept
    }

    /// Whether nothing of the key stays: its line is gone from the host (or there was none) and the store removed its
    /// private key.
    public var leavesNothing: Bool {
      switch line {
      case .removed, .notInstalled: privateKeyLeft == nil
      case .leftOnHost, .fileIncomplete: false
      }
    }
  }

  /// Whether `device` has a key to take back: one added for it, or a private key kept for it.
  public static func hasKey(_ device: Device, keys: any DeviceKeyStore) -> Bool {
    device.authentication == .deviceKey || (try? keys.key(for: device.id)) != nil
  }

  /// Takes the key of `device` back: its line out of the host's authorized keys, signed in with `key` (read before
  /// the device changed, where a change deleted it from the store already), then the private key out of `keys`.
  /// `deviceName` marks a line an earlier build added without recording its mark.
  ///
  /// A key kept for a device that no longer signs in with it (an add or a take-back that could not tell whether its
  /// line is on the host) is taken out the same way where the host's key is pinned: a host that refuses the key holds
  /// no line of it, and one that cannot be reached keeps the private key, so that a later take-back can still sign in
  /// with it and take the line out.
  public static func takeBack(
    _ device: Device, key: Data?, keys: any DeviceKeyStore, keyMaker: any DeviceKeyMaker,
    connector: any RemoteHostConnector, deviceName: String, commandTimeout: Duration = .seconds(30)
  ) async -> Outcome {
    let mark = device.deviceKey.mark ?? deviceKeyComment(deviceName: deviceName)
    var line = Line.notInstalled
    if device.authentication == .deviceKey {
      let removed = await removeLine(
        device, key: key, keyMaker: keyMaker, connector: connector, timeout: commandTimeout)
      switch removed {
      case nil: line = .removed
      case .incomplete(let copy, let detail)?: line = .fileIncomplete(copy: copy, detail: detail)
      case let error?: line = .leftOnHost(mark: mark, file: device.deviceKey.file, detail: describe(error))
      }
    } else if let key, device.fingerprint != nil {
      let removed = await removeLine(
        device, key: key, keyMaker: keyMaker, connector: connector, timeout: commandTimeout, refusedIsGone: true)
      switch removed {
      case nil: line = .removed
      // The host refused the key: no line of it is in effect.
      case .refused?: line = .notInstalled
      // It signed in, but its line is somewhere the app does not look: trying again gives the same answer, so the
      // private key goes and the user is told which line stays.
      case .notFound?: line = .leftOnHost(mark: mark, file: device.deviceKey.file, detail: describe(.notFound))
      case .incomplete(let copy, let detail)?:
        return Outcome(
          line: .fileIncomplete(copy: copy, detail: detail), privateKeyKept: holds(keys, device.id, key))
      case let error?:
        return Outcome(
          line: .leftOnHost(mark: mark, file: device.deviceKey.file, detail: describe(error)),
          privateKeyKept: holds(keys, device.id, key))
      }
    }
    // Only the key taken back: after a move, the device's slot may already hold a key made for its new account.
    if let key, !holds(keys, device.id, key) { return Outcome(line: line) }
    do {
      try keys.delete(for: device.id)
      return Outcome(line: line)
    } catch {
      return Outcome(line: line, privateKeyLeft: String(describing: error))
    }
  }

  /// Whether `keys` still holds `key` for `device`: a change of the device may have deleted it already, or stored
  /// another in its place.
  private static func holds(_ keys: any DeviceKeyStore, _ device: Device.ID, _ key: Data) -> Bool {
    (try? keys.key(for: device)) == key
  }

  /// Signs in to the host of `device` with `key` and takes the key's line out; why it did not, nil once it did. A file
  /// that does not hold the line is a failure too: the key has just signed in, so its line is somewhere the app does
  /// not look. With `refusedIsGone`, a host that refuses the key is `refused`: it holds no line the key signs in with.
  private static func removeLine(
    _ device: Device, key: Data?, keyMaker: any DeviceKeyMaker, connector: any RemoteHostConnector,
    timeout: Duration, refusedIsGone: Bool = false
  ) async -> LineFailure? {
    guard let key else { return .failed("this app no longer holds the key to sign in with") }
    guard let fingerprint = device.fingerprint else { return .failed("the host's key is not pinned") }
    guard let publicKey = try? keyMaker.publicKey(of: key),
      let body = publicKey.split(separator: " ").dropFirst().first.map(String.init)
    else { return .failed("the key could not be read") }
    let host: any RemoteHost
    do {
      host = try await connector.connect(to: device, credential: .deviceKey(key), hostKey: .pinned(fingerprint))
    } catch ConnectError.authenticationFailed where refusedIsGone {
      return .refused
    } catch {
      return .failed(String(describing: error))
    }
    let failure: LineFailure?
    do {
      let shell = RemoteShell.classify(try await host.run(RemoteShell.probe, timeout: timeout).stdout)
      let change = AuthorizedKeys.Change.remove(body: body)
      failure = AuthorizedKeys.failure(
        of: change, try await host.run(AuthorizedKeys.command(shell, change), timeout: timeout)
      ).map(LineFailure.init)
    } catch {
      failure = .failed(String(describing: error))
    }
    await host.close()
    return failure
  }

  /// Why a line was not taken out: the host's own answer, or a sign-in the host refused.
  private enum LineFailure: Equatable {
    case refused
    case notFound
    case failed(String)
    case incomplete(copy: String, detail: String)

    init(_ error: AuthorizedKeys.ChangeError) {
      switch error {
      case .notFound: self = .notFound
      case .failed(let detail): self = .failed(detail)
      case .incomplete(let copy, let detail): self = .incomplete(copy: copy, detail: detail)
      }
    }
  }

  private static func describe(_ error: LineFailure) -> String {
    switch error {
    case .refused: "the host refused the key"
    case .notFound:
      "the file holds no line carrying this key: it was removed or moved there, or the host reads its keys from "
        + "another file"
    case .failed(let detail): detail
    case .incomplete(let copy, let detail):
      "the file may be incomplete; its earlier content is kept in \(copy): \(detail)"
    }
  }
}

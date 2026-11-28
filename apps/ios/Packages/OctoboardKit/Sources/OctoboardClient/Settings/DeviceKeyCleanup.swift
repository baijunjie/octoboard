import Foundation
import OctoboardTransport

/// The app's clean-up before uninstalling ("Clean up before uninstalling" in
/// `docs/product/remote-devices-in-the-ios-app.md`), for what an app on a phone adds outside itself: its own key on the
/// hosts of the saved devices, and the private keys its keychain holds. Every installed key is taken back, the hosts
/// spoken to side by side, and each device's key turned off, the device itself staying. A private key the keychain kept for a saved device that no longer signs in with it signs in to take out a
/// line that may still be on the host, and is removed once that line is known gone (or not where the key signs in
/// from); one whose host cannot be reached
/// stays, for a later take-back. A private key of a device no longer saved is removed from the keychain at once. Any
/// other saved device is left as it was (as the desktop takes every key back at once).
public enum DeviceKeyCleanup {
  /// What is in effect for an item.
  public enum Kind: Equatable, Sendable {
    /// The device's key is added on its host, its private key in the keychain.
    case installed
    /// The keychain holds a private key the device no longer signs in with, or one of a device no longer saved.
    case privateKeyOnly
  }

  /// One item in effect: a key, by the device it is kept for, with the saved device where there is one.
  public struct Item: Equatable, Sendable, Identifiable {
    public var id: Device.ID
    /// The saved device; nil for a private key kept for a device no longer saved.
    public var device: Device?
    public var kind: Kind

    public init(device: Device, kind: Kind) {
      id = device.id
      self.device = device
      self.kind = kind
    }

    public init(orphan id: Device.ID) {
      self.id = id
      device = nil
      kind = .privateKeyOnly
    }
  }

  /// What could not be read: a saved device the keychain would not answer about (whose private key may be there all
  /// the same), or what made the whole listing incomplete (`device` nil), with what was said.
  public struct Unreadable: Equatable, Sendable {
    public var device: Device?
    public var detail: String

    public init(device: Device?, detail: String) {
      self.device = device
      self.detail = detail
    }
  }

  /// What is in effect: the items, and what could not be read.
  public struct Listing: Equatable, Sendable {
    public var items: [Item]
    public var unreadable: [Unreadable]

    public init(items: [Item], unreadable: [Unreadable] = []) {
      self.items = items
      self.unreadable = unreadable
    }

    /// Whether everything answered in full and nothing is listed: Remove all has nothing to do.
    public var isEmpty: Bool { items.isEmpty && unreadable.isEmpty }
  }

  /// The items in effect for the saved `devices`, in their order, then the private keys of devices no longer saved.
  /// A device whose key is added is listed whether or not the keychain still holds its private key; one that does not
  /// sign in with its key only while the keychain holds the private key. `busy` devices (a key being turned off) are
  /// left out, their own take-back saying what becomes of them. `devicesUnread` says why the saved devices could not be
  /// read in full, so that an empty list is not taken for nothing in effect, and no key is then taken for one of a
  /// device no longer saved.
  public static func list(
    _ devices: [Device], keys: any DeviceKeyStore, busy: Set<Device.ID> = [], devicesUnread: String? = nil
  ) -> Listing {
    var listing = Listing(items: [])
    if let devicesUnread { listing.unreadable.append(Unreadable(device: nil, detail: devicesUnread)) }
    for device in devices where !busy.contains(device.id) {
      if device.authentication == .deviceKey {
        listing.items.append(Item(device: device, kind: .installed))
        continue
      }
      do {
        if try keys.key(for: device.id) != nil { listing.items.append(Item(device: device, kind: .privateKeyOnly)) }
      } catch {
        listing.unreadable.append(Unreadable(device: device, detail: String(describing: error)))
      }
    }
    // Without the saved devices, every key the keychain holds may be one in use: none is taken for a key of a device
    // no longer saved, and the listing says it is incomplete.
    guard devicesUnread == nil else { return listing }
    do {
      let saved = Set(devices.map(\.id))
      for id in try keys.storedDevices() where !saved.contains(id) && !busy.contains(id) {
        listing.items.append(Item(orphan: id))
      }
    } catch {
      listing.unreadable.append(Unreadable(device: nil, detail: String(describing: error)))
    }
    return listing
  }

  /// What became of one item.
  public struct Result: Equatable, Sendable {
    public var item: Item
    public var outcome: DeviceKeyRemoval.Outcome

    public init(item: Item, outcome: DeviceKeyRemoval.Outcome) {
      self.item = item
      self.outcome = outcome
    }

    /// Whether nothing of it stays.
    public var removed: Bool { outcome.leavesNothing }
  }

  /// What Remove all acts on: every item listed, and each saved device the keychain would not answer about, whose
  /// private key is removed all the same (one that is not there counts as removed).
  public static func targets(_ listing: Listing) -> [Item] {
    listing.items
      + listing.unreadable.compactMap { unread in
        unread.device.map { Item(device: $0, kind: .privateKeyOnly) }
      }
  }

  /// Takes every item's key back, side by side so that a host that does not answer holds up no other, handing each
  /// result to `each` as it comes, and returns them all in the items' order. Every item goes through `takeBack` with
  /// the private key the keychain holds for a saved device (none where it cannot be read, which `takeBack` reports as
  /// the line left on the host): an installed key on its device as saved; a private key alone on its device as one
  /// that signs in with a password, which `DeviceKeyRemoval.takeBack` signs in with to take out a line that may still
  /// be there; a key of a device no longer saved with no key, so only the keychain is touched.
  public static func removeAll(
    _ items: [Item], keys: any DeviceKeyStore,
    takeBack: @escaping @Sendable (Device, Data?) async -> DeviceKeyRemoval.Outcome,
    each: @escaping @Sendable (Result) async -> Void = { _ in }
  ) async -> [Result] {
    await withTaskGroup(of: (Int, Result).self) { group in
      for (index, item) in items.enumerated() {
        group.addTask {
          let device: Device
          switch item.kind {
          case .installed: device = item.device ?? Device(id: item.id, user: "", host: "")
          case .privateKeyOnly:
            device = (item.device ?? Device(id: item.id, user: "", host: "")).keyTurnedOff()
          }
          // A saved device's private key goes with it, so a key whose line may be on the host is taken out there; a
          // key of a device no longer saved has no host to go to.
          let key = item.device == nil ? nil : ((try? keys.key(for: item.id)) ?? nil)
          let result = Result(item: item, outcome: await takeBack(device, key))
          await each(result)
          return (index, result)
        }
      }
      var results: [(Int, Result)] = []
      for await result in group { results.append(result) }
      return results.sorted { $0.0 < $1.0 }.map(\.1)
    }
  }

  /// The saved device as `result` leaves it, where its key is to be turned off: an installed key's device, and only
  /// while it still names the account the key was taken back from (`latest` is the device as saved now), so that an
  /// edit made meanwhile stands. Nil where nothing is to change.
  public static func turnedOff(after result: Result, latest: Device?) -> Device? {
    guard result.item.kind == .installed, let taken = result.item.device, let latest,
      latest.identity == taken.identity
    else { return nil }
    return latest.keyTurnedOff()
  }
}

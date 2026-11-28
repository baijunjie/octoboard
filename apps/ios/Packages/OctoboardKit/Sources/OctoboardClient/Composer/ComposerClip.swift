import Foundation

/// The chips of a selection copied or cut in a composer, put on the clipboard beside its plain text ("Copying and
/// pasting chips" in `docs/product/message-composer.md`): a paste into a composer of a session on the same host of the
/// same device brings them back, mentions as they were and images and files as chips of the same files on that host;
/// anywhere else (another app, a session on another host or device) the paste takes the plain text, as the desktop's
/// `clipboardOrigin` decides.
public struct ComposerClip: Codable, Equatable, Sendable {
  /// The clipboard type the clip is written under, beside the plain text.
  public static let pasteboardType = "app.octoboard.composer-chips"

  /// An image or file the clip holds a chip of: its id in the clip's draft, its name, whether it went as an image, and
  /// its path on the session's host.
  public struct File: Codable, Equatable, Sendable {
    public var id: UUID
    public var name: String
    public var image: Bool
    public var path: String
  }

  /// The device (`DeviceClient.id`) the clip was copied on.
  public var device: String
  /// The host (`Session.hostId`) of the session it was copied from, where the chips' paths and mentions hold.
  public var host: String
  /// The selection as a draft holds it, each chip its marker.
  public var draft: String
  public var files: [File]

  /// The clip of `draft`, a selection of the composer of a session on `host` of `device` holding `attachments`: an
  /// image or file chip whose file has not arrived (or is not held) is left out, as it could not be sent from another
  /// composer.
  public static func of(
    _ draft: String, attachments: [ComposerAttachment], device: String, host: String
  ) -> ComposerClip {
    var files: [File] = []
    var gone: Set<UUID> = []
    for id in ComposerDraft.placedAttachments(in: draft) {
      guard let attachment = attachments.first(where: { $0.id == id }), let path = attachment.path else {
        gone.insert(id)
        continue
      }
      files.append(File(id: id, name: attachment.name, image: attachment.route == .messageImage, path: path))
    }
    return ComposerClip(
      device: device, host: host, draft: ComposerDraft.removing(attachments: gone, from: draft), files: files)
  }
}

extension SessionComposer {
  /// Takes `clip`, pasted into this composer, where it was copied for a session on the same `host` of the same
  /// `device`: its files become attachments of this composer, arrived, each under an id of its own and by the route the
  /// session gives it (`AttachmentRoute.of`: an image as a file where the agent takes no images or ten are held), a file
  /// with no route left out; returns the draft to insert, its markers naming them. Nil for a clip from elsewhere, whose
  /// plain text is pasted instead.
  public func adopt(
    _ clip: ComposerClip, device: String, host: String, capabilities: ComposerCapabilities
  ) -> String? {
    guard clip.device == device, clip.host == host else { return nil }
    var draft = clip.draft
    var images = imagesHeld
    var gone: Set<UUID> = []
    for file in clip.files {
      guard
        let route = AttachmentRoute.of(
          image: file.image, takesImages: capabilities.takesImages, imagesHeld: images,
          limits: capabilities.attachmentLimits)
      else {
        gone.insert(file.id)
        continue
      }
      if route == .messageImage { images += 1 }
      let id = UUID()
      attachments.append(ComposerAttachment(id: id, name: file.name, route: route, state: .ready(path: file.path)))
      draft = draft.replacingOccurrences(
        of: ComposerDraft.marker(.attachment(file.id)), with: ComposerDraft.marker(.attachment(id)))
    }
    return ComposerDraft.removing(attachments: gone, from: draft)
  }
}

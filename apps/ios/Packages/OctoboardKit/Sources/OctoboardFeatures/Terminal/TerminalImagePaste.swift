import OctoboardClient
import SwiftUI

/// An image pasted into a session's terminal (`docs/product/pasting-images.md`): saved for it (in 256 KiB parts, or in
/// one frame to a daemon that predates them) and its path, quoted where it holds whitespace, handed to `deliver` to
/// paste into the terminal. The image is taken in the pasteboard's own format where the daemon takes it, and only one
/// in another format is converted, to PNG as the desktop window does (`ImageConversion`), so a JPEG photo is not inflated
/// past the daemon's limit by re-encoding. The save takes one of the device's image upload slots (`UploadSlots`), as the composer's images do, so
/// the two together never hold more uploads than the daemon takes. A refusal is shown through the error center; a save
/// the connection dropped is not retried. The composer's attachments go their own way (`SessionComposer.attach`).
@MainActor
enum TerminalImagePaste {
  static func paste(
    _ data: Data, client: DeviceClient, session: String, l: Localizer,
    deliver: @escaping @MainActor (String) async -> Void
  ) {
    let title = l.shared("terminal.pasteImageFailedTitle")
    Task {
      // `image_unconvertible` and `image_too_large` are raised here worded already: they are listed in
      // `DaemonWording.appWordedCodes`, so the app does not take them for failures it has no words for.
      guard let image = ImageConversion.prepared(data, converting: .png) else {
        client.report(
          DaemonError(code: "image_unconvertible", message: l.shared("terminal.pasteImageUnconvertible")), title: title)
        return
      }
      let slots = DeviceTerminals.of(client).uploadSlots
      guard await slots.acquire(.image) else { return }
      defer { slots.release(.image) }
      do {
        let path = try await PastedImage.save(image, session: session) { body throws(RequestError) in
          try await client.request(body)
        }
        await deliver(PastedImage.pasteText(path: path))
      } catch PastedImage.Failure.tooLarge {
        let limit = String(PastedImage.maxBytes / 1024 / 1024)
        client.report(
          DaemonError(code: "image_too_large", message: l.shared("terminal.pasteImageTooLarge", limit)), title: title)
      } catch PastedImage.Failure.request(.daemon(let error)) {
        client.report(error, title: title)
      } catch {
        // A save the connection dropped is not retried.
      }
    }
  }
}

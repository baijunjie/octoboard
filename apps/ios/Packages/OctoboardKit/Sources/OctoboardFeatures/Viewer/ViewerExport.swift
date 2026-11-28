import SwiftUI
import UniformTypeIdentifiers

/// A file for the document exporter ("Save to Files"): written under the name the exporter was given, from bytes held
/// in memory or from a temporary file a download wrote.
struct ViewerExportDocument: FileDocument {
  enum Content {
    case data(Data)
    case file(URL)
  }

  static var readableContentTypes: [UTType] { [.data] }
  var content: Content

  init(data: Data) {
    content = .data(data)
  }

  init(file: URL) {
    content = .file(file)
  }

  init(configuration: ReadConfiguration) throws {
    content = .data(configuration.file.regularFileContents ?? Data())
  }

  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
    switch content {
    case .data(let data): FileWrapper(regularFileWithContents: data)
    case .file(let url): try FileWrapper(url: url)
    }
  }
}

/// A file offered to the share sheet: its bytes are written to a temporary file named as the file when the sheet asks
/// for them, so the receiver gets the file under its own name.
struct ViewerSharedFile: Transferable {
  var name: String
  var data: Data

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .data) { file in
      let directory = FileManager.default.temporaryDirectory.appending(
        path: UUID().uuidString, directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let url = directory.appending(path: file.name, directoryHint: .notDirectory)
      try file.data.write(to: url)
      return SentTransferredFile(url)
    }
  }
}

/// A temporary copy of a file, ready for the share sheet.
struct ViewerSharedCopy: Identifiable {
  let id = UUID()
  var url: URL
}

/// The system share sheet for a downloaded copy; `onFinish` is told once it was used or dismissed, and the copy is
/// removed then.
struct ViewerShareSheet: View {
  var url: URL
  var onFinish: () -> Void

  var body: some View {
    #if canImport(UIKit)
      ActivityView(url: url, onFinish: onFinish)
        .presentationDetents([.medium, .large])
        .ignoresSafeArea()
    #else
      Color.clear.onAppear { onFinish() }
    #endif
  }
}

#if canImport(UIKit)
  private struct ActivityView: UIViewControllerRepresentable {
    var url: URL
    var onFinish: () -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
      let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
      controller.completionWithItemsHandler = { _, _, _, _ in onFinish() }
      return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
  }
#endif

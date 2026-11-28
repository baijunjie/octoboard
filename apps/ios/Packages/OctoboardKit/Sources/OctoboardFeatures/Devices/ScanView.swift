import OctoboardTransport
import SwiftUI

#if canImport(UIKit)
  import VisionKit
#endif

/// Adds a device by scanning the QR code of its connection details. Where the camera cannot scan (the simulator, no
/// camera, camera access off) it says so and offers the other two ways.
struct ScanView: View {
  var onDetails: (ConnectionDetails) -> Void
  var onPaste: () -> Void
  var onManual: () -> Void
  var onCancel: () -> Void
  @Environment(\.localizer) private var l
  @State private var rejected = false
  @State private var accepted = false

  var body: some View {
    NavigationStack {
      content
        .navigationTitle(l.app("devices.scanQR"))
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(l.shared("common.cancel"), action: onCancel)
          }
        }
    }
  }

  @ViewBuilder private var content: some View {
    if canScan {
      scanner
    } else {
      ContentUnavailableView {
        Label(l.app("devices.scan.unavailable.title"), systemImage: "qrcode.viewfinder")
      } description: {
        Text(verbatim: l.app("devices.scan.unavailable.message"))
      } actions: {
        Button(l.app("devices.pasteDetails"), action: onPaste)
          .buttonStyle(.borderedProminent)
        Button(l.app("devices.enterManually"), action: onManual)
      }
    }
  }

  private var canScan: Bool {
    #if canImport(UIKit)
      DataScannerViewController.isSupported && DataScannerViewController.isAvailable
    #else
      false
    #endif
  }

  @ViewBuilder private var scanner: some View {
    #if canImport(UIKit)
      ZStack(alignment: .bottom) {
        QRScanner(onPayload: handle)
          .ignoresSafeArea(edges: .bottom)
        Text(verbatim: rejected ? l.app("devices.scan.invalid") : l.app("devices.scan.hint"))
          .font(.subheadline)
          .multilineTextAlignment(.center)
          .padding(.horizontal, 16)
          .padding(.vertical, 10)
          .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
          .padding()
      }
    #endif
  }

  /// The first payload that is connection details fills the form; any other is hinted at and scanning goes on.
  private func handle(_ payload: String) {
    guard !accepted else { return }
    if let details = ConnectionDetails(payload) {
      accepted = true
      onDetails(details)
    } else {
      rejected = true
    }
  }
}

#if canImport(UIKit)
  /// The camera view that reads QR codes, handing each payload it recognizes to `onPayload`.
  private struct QRScanner: UIViewControllerRepresentable {
    var onPayload: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
      let scanner = DataScannerViewController(
        recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
        recognizesMultipleItems: false, isHighFrameRateTrackingEnabled: false, isPinchToZoomEnabled: true,
        isGuidanceEnabled: false, isHighlightingEnabled: true)
      scanner.delegate = context.coordinator
      return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
      context.coordinator.onPayload = onPayload
      if !scanner.isScanning { try? scanner.startScanning() }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
      scanner.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onPayload: onPayload) }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
      var onPayload: (String) -> Void

      init(onPayload: @escaping (String) -> Void) { self.onPayload = onPayload }

      func dataScanner(
        _ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]
      ) {
        for case .barcode(let barcode) in addedItems {
          if let payload = barcode.payloadStringValue { onPayload(payload) }
        }
      }

      func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) {
        if case .barcode(let barcode) = item, let payload = barcode.payloadStringValue { onPayload(payload) }
      }
    }
  }
#endif

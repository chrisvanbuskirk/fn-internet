#if !targetEnvironment(macCatalyst)
@preconcurrency import AVFoundation
import SwiftUI
import Vision
import VisionKit
struct QRScannerView: View {
    let onScan: (PairInvite) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var status: CameraStatus = .checking
    @State private var hint = "Point your camera at the QR code in Settings → Remote access on your Mac."

    private enum CameraStatus { case checking, authorized, denied, unavailable }

    private var useVisionScanner: Bool {
        DataScannerViewController.isSupported && DataScannerViewController.isAvailable
    }

    var body: some View {
        NavigationStack {
            Group {
                switch status {
                case .checking:
                    ProgressView("Starting camera…")
                case .authorized:
                    ZStack(alignment: .bottom) {
                        if useVisionScanner {
                            VisionQRScanner { payload in
                                handleDetected(payload)
                            }
                            .ignoresSafeArea()
                        } else {
                            CameraPreview { payload in
                                handleDetected(payload)
                            }
                            .ignoresSafeArea()
                        }
                        VStack(spacing: 12) {
                            if !useVisionScanner {
                                RoundedRectangle(cornerRadius: 20, style: .continuous)
                                    .strokeBorder(.white.opacity(0.85), lineWidth: 2)
                                    .frame(width: 240, height: 240)
                                    .frame(maxHeight: .infinity)
                            } else {
                                Spacer()
                            }
                            Text(hint)
                                .font(.footnote)
                                .multilineTextAlignment(.center)
                                .foregroundStyle(.white)
                                .padding(.horizontal, 20)
                                .padding(.vertical, 12)
                                .background(.black.opacity(0.72), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .padding(.horizontal, 24)
                                .padding(.bottom, 28)
                        }
                        .allowsHitTesting(false)
                    }
                case .denied:
                    ContentUnavailableView(
                        "Camera access is off",
                        systemImage: "camera.fill",
                        description: Text("Allow camera access for fn internet in iOS Settings, or scan the QR code with the built-in Camera app.")
                    )
                case .unavailable:
                    ContentUnavailableView(
                        "Camera unavailable",
                        systemImage: "camera.metering.unknown",
                        description: Text("This device has no available camera. Paste your Mac’s Tailscale address instead.")
                    )
                }
            }
            .navigationTitle("Scan QR code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .task { await prepareCamera() }
        }
    }

    private func handleDetected(_ payload: String) {
        if let invite = PairInvite(string: payload) {
            onScan(invite)
        } else {
            hint = "That isn’t an fn internet pairing code. Point at the QR code in Settings → Remote access on your Mac."
        }
    }

    private func prepareCamera() async {
        guard AVCaptureDevice.default(for: .video) != nil else {
            status = .unavailable
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            status = .authorized
        case .notDetermined:
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            status = granted ? .authorized : .denied
        case .denied, .restricted:
            status = .denied
        @unknown default:
            status = .denied
        }
    }
}

/// Native VisionKit QR scanner: handles device/iPad orientation, autofocus/macro switching,
/// pinch-to-zoom, live QR highlighting, and high-density QR codes reliably.
private struct VisionQRScanner: UIViewControllerRepresentable {
    let onDetect: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onDetect: onDetect)
    }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let controller = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .accurate,
            recognizesMultipleItems: false,
            isHighFrameRateTrackingEnabled: true,
            isPinchToZoomEnabled: true,
            isGuidanceEnabled: true,
            isHighlightingEnabled: true
        )
        controller.delegate = context.coordinator
        context.coordinator.start(controller)
        return controller
    }

    func updateUIViewController(_ uiViewController: DataScannerViewController, context: Context) {
        context.coordinator.onDetect = onDetect
        if !context.coordinator.delivered && !uiViewController.isScanning {
            context.coordinator.start(uiViewController)
        }
    }

    static func dismantleUIViewController(_ uiViewController: DataScannerViewController, coordinator: Coordinator) {
        uiViewController.stopScanning()
    }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var onDetect: (String) -> Void
        var delivered = false

        init(onDetect: @escaping (String) -> Void) {
            self.onDetect = onDetect
        }

        func start(_ controller: DataScannerViewController) {
            guard !delivered, !controller.isScanning else { return }
            try? controller.startScanning()
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            handle(items: addedItems, scanner: dataScanner)
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didUpdate updatedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            handle(items: updatedItems, scanner: dataScanner)
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) {
            handle(items: [item], scanner: dataScanner)
        }

        private func handle(items: [RecognizedItem], scanner: DataScannerViewController) {
            guard !delivered else { return }
            for item in items {
                guard case .barcode(let barcode) = item,
                      let payload = barcode.payloadStringValue,
                      !payload.isEmpty else { continue }
                if PairInvite(string: payload) != nil {
                    delivered = true
                    scanner.stopScanning()
                    onDetect(payload)
                    return
                }
                onDetect(payload)
            }
        }
    }
}

private struct CameraPreview: UIViewControllerRepresentable {
    let onDetect: (String) -> Void

    func makeUIViewController(context: Context) -> ScannerViewController {
        ScannerViewController(onDetect: onDetect)
    }

    func updateUIViewController(_ uiViewController: ScannerViewController, context: Context) {}
}

private final class ScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let onDetect: (String) -> Void
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "com.fninternet.reader.qr")
    private var preview: AVCaptureVideoPreviewLayer?
    private var rotationCoordinator: AVCaptureDevice.RotationCoordinator?
    private var rotationObservation: NSKeyValueObservation?
    private var delivered = false

    init(onDetect: @escaping (String) -> Void) {
        self.onDetect = onDetect
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
                ?? AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device) else { return }

        if (try? device.lockForConfiguration()) != nil {
            if device.isFocusModeSupported(.continuousAutoFocus) {
                device.focusMode = .continuousAutoFocus
            }
            if device.isAutoFocusRangeRestrictionSupported {
                device.autoFocusRangeRestriction = .near
            }
            if device.isExposureModeSupported(.continuousAutoExposure) {
                device.exposureMode = .continuousAutoExposure
            }
            device.unlockForConfiguration()
        }

        session.beginConfiguration()
        if session.canSetSessionPreset(.hd1920x1080) {
            session.sessionPreset = .hd1920x1080
        }
        guard session.canAddInput(input) else {
            session.commitConfiguration()
            return
        }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else {
            session.commitConfiguration()
            return
        }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        if output.availableMetadataObjectTypes.contains(.qr) {
            output.metadataObjectTypes = [.qr]
        }
        session.commitConfiguration()

        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.addSublayer(layer)
        preview = layer

        let coordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: layer)
        rotationCoordinator = coordinator
        applyRotation(coordinator.videoRotationAngleForHorizonLevelPreview)
        rotationObservation = coordinator.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.new]) { [weak self] coord, _ in
            let angle = coord.videoRotationAngleForHorizonLevelPreview
            Task { @MainActor [weak self] in
                self?.applyRotation(angle)
            }
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
        if let angle = rotationCoordinator?.videoRotationAngleForHorizonLevelPreview {
            applyRotation(angle)
        }
    }

    private func applyRotation(_ angle: CGFloat) {
        guard let connection = preview?.connection,
              connection.isVideoRotationAngleSupported(angle) else { return }
        connection.videoRotationAngle = angle
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        delivered = false
        let capture = session
        queue.async { if !capture.isRunning { capture.startRunning() } }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        let capture = session
        queue.async { if capture.isRunning { capture.stopRunning() } }
    }

    nonisolated func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        let payloads = metadataObjects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }
        guard !payloads.isEmpty else { return }
        Task { @MainActor [weak self] in
            guard let self, !self.delivered else { return }
            for value in payloads {
                if PairInvite(string: value) != nil {
                    self.delivered = true
                    let capture = self.session
                    self.queue.async { capture.stopRunning() }
                    self.onDetect(value)
                    return
                }
            }
            if let first = payloads.first {
                self.onDetect(first)
            }
        }
    }
}
#endif

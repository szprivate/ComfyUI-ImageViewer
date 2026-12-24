import Vision
import Security
import simd
import SwiftUI
import ARKit
import CryptoKit
import VisionKit

// The QR code pins this one session's certificate, including on a private LAN.
private final class CertificatePin: NSObject, URLSessionDelegate {
    let expected: String
    init(_ fingerprint: String) { expected = fingerprint }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let certs = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = certs.first else { completionHandler(.cancelAuthenticationChallenge, nil); return }
        let hash = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
            .map { String(format: "%02x", $0) }.joined()
        guard hash == expected else { completionHandler(.cancelAuthenticationChallenge, nil); return }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

final class CameraLink: NSObject, ObservableObject, ARSessionDelegate {
    @Published var preview: UIImage?
    @Published var status = "Scan the pairing code or paste the link"
    @Published var recording = false
    @Published var connected = false
    @Published var mm = 35.0
    @Published var focus = 5.0
    @Published var aperture = 0.0
    var editing = false
    private let ar = ARSession()
    private var network: URLSession?
    private var socket: URLSessionWebSocketTask?
    private var last = 0.0
    private var sending = false
    private var orientation: UIInterfaceOrientation?

    func connect(_ link: String) {
        guard ARWorldTrackingConfiguration.isSupported else { status = "ARKit world tracking is unavailable"; return }
        guard var url = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme == "https", url.host != nil, url.port != nil,
              let code = url.fragment?.split(separator: "."), code.count == 2,
              code[0].count == 24, code[1].count == 64 else { status = "Invalid pairing link"; return }
        close()
        url.scheme = "wss"
        url.path = "/control"
        url.fragment = nil
        guard let endpoint = url.url else { return }
        let network = URLSession(configuration: .ephemeral, delegate: CertificatePin(String(code[1])), delegateQueue: .main)
        self.network = network
        let task = network.webSocketTask(with: endpoint)
        socket = task
        connected = true
        status = "Pairing…"
        task.resume()
        task.send(.string(String(code[0]))) { [weak self] error in
            DispatchQueue.main.async {
                guard let self, self.socket === task else { return }
                if let error { self.close(error.localizedDescription); return }
                self.receive(task)
            }
        }
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            DispatchQueue.main.async {
                guard let self, self.socket === task else { return }
                switch result {
                case .failure(let error): self.close(error.localizedDescription); return
                case .success(.data(let bytes)): self.preview = UIImage(data: bytes)
                case .success(.string(let message)):
                    if let data = try? JSONSerialization.jsonObject(with: Data(message.utf8)) as? [String: Any],
                       data["type"] as? String == "settings" {
                        self.recording = data["recording"] as? Bool ?? false
                        if !self.editing {
                            self.mm = data["mm"] as? Double ?? self.mm
                            self.focus = data["focus"] as? Double ?? self.focus
                            self.aperture = data["aperture"] as? Double ?? self.aperture
                        }
                        if self.ar.delegate == nil {
                            self.ar.delegateQueue = .main
                            self.ar.delegate = self
                            self.ar.run(ARWorldTrackingConfiguration(), options: [.resetTracking, .removeExistingAnchors])
                        }
                    }
                @unknown default: break
                }
                self.receive(task)
            }
        }
    }

    func close(_ reason: String = "Disconnected") {
        ar.pause()
        ar.delegate = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        network?.invalidateAndCancel()
        network = nil
        preview = nil
        recording = false
        connected = false
        sending = false
        orientation = nil
        status = reason
    }

    func send(_ payload: [String: Any], pose: Bool = false) {
        guard let task = socket, let bytes = try? JSONSerialization.data(withJSONObject: payload) else { return }
        if pose { sending = true }
        task.send(.string(String(decoding: bytes, as: UTF8.self))) { [weak self] error in
            DispatchQueue.main.async {
                guard let self, self.socket === task else { return }
                if pose { self.sending = false }
                if let error { self.close(error.localizedDescription) }
            }
        }
    }

    func session(_ session: ARSession, didFailWithError error: Error) { close(error.localizedDescription) }

    func session(_ session: ARSession, didUpdate frame: ARFrame) {
        guard !sending, frame.timestamp-last >= 1.0/60.0 else { return }
        guard case .normal = frame.camera.trackingState else {
            status = "Acquiring tracking · move slowly in a well-lit room"
            return
        }
        let ui = (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.interfaceOrientation ?? .portrait
        if orientation != ui { orientation = ui; send(["action":"recenter"]) }
        let transform = frame.camera.viewMatrix(for: ui).inverse
        let p = transform.columns.3
        let q = simd_quatf(transform).normalized.vector
        last = frame.timestamp
        if status != "ARKit · tracking" { status = "ARKit · tracking" }
        send(["source":"ARKit", "p":[p.x,p.y,p.z], "q":[q.x,q.y,q.z,q.w]], pose: true)
    }
}

struct Scanner: UIViewControllerRepresentable {
    let accept: (String) -> Void
    class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var accept: ((String) -> Void)?
        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in items {
                if case .barcode(let barcode) = item, let text = barcode.payloadStringValue {
                    scanner.stopScanning()
                    accept?(text)
                    accept = nil
                    return
                }
            }
        }
    }
    func makeCoordinator() -> Coordinator { let c = Coordinator(); c.accept = accept; return c }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])])
        scanner.delegate = context.coordinator
        try? scanner.startScanning()
        return scanner
    }
    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}
}

@main
struct VirtualCamera: App {
    @StateObject private var link = CameraLink()
    @State private var address = ""
    @State private var scanning = false
    @State private var scanned: String?
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup {
            VStack {
                Text(link.status).font(.caption)
                if link.connected {
                    if let image = link.preview { Image(uiImage: image).resizable().scaledToFit() }
                    else { ProgressView().frame(maxHeight: .infinity) }
                    HStack {
                        Text("\(Int(link.mm))mm")
                        Slider(value: $link.mm, in: 5...500, onEditingChanged: { link.editing = $0 })
                            .onChange(of: link.mm) { if link.editing { link.send(["mm":$0]) } }
                        Text(String(format: "Focus %.1f", link.focus))
                        Slider(value: $link.focus, in: 0.1...100, onEditingChanged: { link.editing = $0 })
                            .onChange(of: link.focus) { if link.editing { link.send(["focus":$0]) } }
                        Text(String(format: "ƒ%.1f", link.aperture))
                        Slider(value: $link.aperture, in: 0...32, onEditingChanged: { link.editing = $0 })
                            .onChange(of: link.aperture) { if link.editing { link.send(["aperture":$0]) } }
                    }.font(.caption)
                    HStack {
                        Button("Recenter") { link.send(["action":"recenter"]) }
                        Button(link.recording ? "Stop" : "Record") { link.send(["action":"record"]) }.tint(.red)
                        Button("Pose") { link.send(["action":"still"]) }
                        Button("Exit") { link.close() }
                    }.buttonStyle(.borderedProminent)
                } else {
                    if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                        Button("Scan QR code") { scanning = true }.buttonStyle(.borderedProminent)
                    }
                    TextField("Pairing link", text:$address).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().textFieldStyle(.roundedBorder)
                    Button("Connect") { link.connect(address); address = "" }
                }
            }.padding().preferredColorScheme(.dark)
            .sheet(isPresented:$scanning, onDismiss:{
                if let value = scanned { link.connect(value); scanned = nil }
            }) { Scanner { scanned = $0; scanning = false } }
            .onChange(of: phase) { if $0 == .background { link.close() } }
        }
    }
}

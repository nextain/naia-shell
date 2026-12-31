import Foundation
import AVFoundation
import Capacitor

/**
 * Capacitor iOS plugin providing hardware-AEC voice communication audio
 * session management (`AVAudioSession.Category.playAndRecord`,
 * `AVAudioSession.Mode.voiceChat`, `.allowBluetooth` / `.defaultToSpeaker`)
 * with session-token isolation and clean deactivation.
 */
@objc(NaiaVoiceAudioPlugin)
public class NaiaVoiceAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NaiaVoiceAudioPlugin"
    public let jsName = "NaiaVoiceAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "acquireAudioSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "releaseAudioSession", returnType: CAPPluginReturnPromise)
    ]

    private let lock = NSLock()
    private var activeSessionToken: String?

    @objc func isAvailable(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        let supported = session.availableCategories.contains(.playAndRecord)
        call.resolve([
            "supported": supported,
            "platform": "ios"
        ])
    }

    @objc func acquireAudioSession(_ call: CAPPluginCall) {
        let wantAec = call.getBool("aec") ?? true
        let wantBluetoothSco = call.getBool("bluetoothSco") ?? false

        lock.lock()
        defer { lock.unlock() }

        let session = AVAudioSession.sharedInstance()
        var options: AVAudioSession.CategoryOptions = [.defaultToSpeaker]
        if wantBluetoothSco {
            options.insert(.allowBluetooth)
        }

        let mode: AVAudioSession.Mode = wantAec ? .voiceChat : .default

        do {
            try session.setCategory(.playAndRecord, mode: mode, options: options)
            try session.setActive(true, options: [])
            let token = UUID().uuidString
            activeSessionToken = token
            call.resolve([
                "ok": true,
                "sessionToken": token
            ])
        } catch {
            activeSessionToken = nil
            call.resolve([
                "ok": false,
                "error": error.localizedDescription
            ])
        }
    }

    @objc func releaseAudioSession(_ call: CAPPluginCall) {
        let requestedToken = call.getString("sessionToken")

        lock.lock()
        defer { lock.unlock() }

        guard let currentToken = activeSessionToken else {
            call.resolve()
            return
        }

        if let requestedToken = requestedToken, requestedToken != currentToken {
            call.resolve()
            return
        }

        let session = AVAudioSession.sharedInstance()
        do {
            try session.setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            // Ignore deactivation errors during teardown.
        }
        activeSessionToken = nil
        call.resolve()
    }
}

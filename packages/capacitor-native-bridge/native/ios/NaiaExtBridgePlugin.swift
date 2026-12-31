import Foundation
import CoreFoundation
import UIKit
import UniformTypeIdentifiers
import CryptoKit
import Darwin
import Security
import Capacitor

/// Retains a `UIDocumentPickerDelegate` instance until the picker finishes or cancels.
private final class ExtBridgeDocumentPickerDelegate: NSObject, UIDocumentPickerDelegate {
    private let onPick: ([URL]) -> Void
    private let onCancel: () -> Void
    private let lock = NSLock()
    private var settled = false

    init(onPick: @escaping ([URL]) -> Void, onCancel: @escaping () -> Void) {
        self.onPick = onPick
        self.onCancel = onCancel
    }

    private func settleOnce(_ action: () -> Void) {
        lock.lock()
        if settled {
            lock.unlock()
            return
        }
        settled = true
        lock.unlock()
        action()
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        settleOnce {
            self.onPick(urls)
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        settleOnce {
            self.onCancel()
        }
    }
}

/// Capacitor iOS plugin implementing `naia-ext-bridge:v1` (v1.2).
///
/// Deliberately exposes `stageAtomicExport` / `presentAtomicExport` /
/// `cleanupAtomicExport` (and NOT `prepareTwoPhaseSave`) so
/// `ext-bridge-adapter.ts` auto-selects `saveCommitMode = "atomic_export"`.
///
/// Security invariants:
/// - `openFile`: `UIDocumentPickerViewController(forOpeningContentTypes:asCopy:true)`,
///   bounded 25 MiB (+1 probe), strict extension allowlist paired with ZIP/OLE2 magic,
///   unconditional temp-copy deletion on all exit paths.
/// - `saveCopy` (`atomic_export`): `stageAtomicExport` writes app-private temp file
///   in `cachesDirectory/ext-export-stage/<stageId>/` without presenting picker;
///   `presentAtomicExport` transitions `.staged -> .presenting` under `NSLock` and
///   returns `ALREADY_PRESENTING` if already presenting; `cleanupAtomicExport` returns
///   `ALREADY_PRESENTING` if `.presenting` (never fakes `CANCELLED`) and deletes
///   staging dir on all exit paths.
/// - `shareFile`: `UIActivityViewController` with iPad `popoverPresentationController`
///   anchor; returns `shared: true, completionStatus: "completed"` ONLY when
///   `completed == true`, `CANCELLED` when dismissed without error, and deletes temp dir.
/// - `draftSync`: 7 cohesive methods under
///   `applicationSupportDirectory/ext-drafts/<accountScopeHash>/<appId>/` with
///   `isExcludedFromBackup = true`, zero Unicode normalization, raw UTF-8 SHA-256
///   leaf keys, generation-stamped crash-atomic blob overwrite, file + dir `fsync`,
///   sync-gated stale-blob sweep, SHA-256 verification on read, 7d TTL, LRU 5 cap,
///   and 128 MiB per-app quota.
@objc(NaiaExtBridgePlugin)
public class NaiaExtBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NaiaExtBridgePlugin"
    public let jsName = "NaiaExtBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "openFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stageAtomicExport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "presentAtomicExport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cleanupAtomicExport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "draftProbe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "draftGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "draftList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "draftPut", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "draftDiscard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purgeApp", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purgeAccount", returnType: CAPPluginReturnPromise)
    ]

    private static let maxBytes = 26_214_400 // 25 MiB
    private static let defaultMaxSnapshots = 5
    private static let defaultTtlDays = 7
    private static let ttlMs: Int64 = 7 * 24 * 60 * 60 * 1000
    private static let appQuotaBytes: Int64 = 128 * 1024 * 1024 // 128 MiB
    private static let maxSafeJsInt: Int64 = 9_007_199_254_740_991
    private static let stageTtlMs: Int64 = 5 * 60 * 1000
    private static let maxStagedExports = 16

    private static let extDraftsDirName = "ext-drafts"
    private static let extExportStageDirName = "ext-export-stage"
    private static let extShareDirName = "ext-share"

    private static let zipMagic: [UInt8] = [0x50, 0x4B, 0x03, 0x04]
    private static let ole2Magic: [UInt8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]

    private static let allowedOpenExts: Set<String> = [".docx", ".hwpx", ".hwp"]
    private static let allowedSaveExts: Set<String> = [".docx", ".hwpx"]
    private static let allowedShareExts: Set<String> = [".docx", ".hwpx", ".hwp"]

    private static let accountScopeHexPattern = "^[0-9a-f]{64}$"
    private static let appIdPattern = "^[A-Za-z0-9._-]{1,128}$"
    private static let docKeyPattern =
        "^(host:[a-f0-9]{64}:[a-f0-9]{64}|local:[a-f0-9]{64}:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|new:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$"
    private static let keyPrefixPattern =
        "^(host:[a-f0-9]{64}:|local:[a-f0-9]{64}:|local:|new:)$"

    private enum StagedExportState {
        case staged
        case presenting
    }

    private struct StagedExportSession {
        let stageId: String
        let dirUrl: URL
        let fileUrl: URL
        let docRevision: Int64?
        let createdAtMs: Int64
        var state: StagedExportState
    }

    internal struct DraftEnvelope {
        let record: [String: Any]
        let blobFile: String
        let bytesSha256: String
        let savedAtMs: Int64
        let lastAccessedAtMs: Int64
        let docKey: String
        let byteLength: Int64
        let jsonUrl: URL
    }

    internal struct DraftStoreError: Error {
        let errorCode: String
        let message: String
    }

    private let ioQueue = DispatchQueue(label: "land.naia.capacitor.ext.io", qos: .userInitiated)
    private let stageLock = NSLock()
    private var stagedExports: [String: StagedExportSession] = [:]
    private var stagedExportOrder: [String] = []

    private let delegateLock = NSLock()
    private var activeDelegates: [UUID: ExtBridgeDocumentPickerDelegate] = [:]

    private let draftLock = NSLock()

    // -----------------------------------------------------------------------
    // Helper utilities & strict validators (ZERO Unicode normalization)
    // -----------------------------------------------------------------------

    private static func nowMs() -> Int64 {
        return Int64(Date().timeIntervalSince1970 * 1000.0)
    }

    private static func errorResult(_ errorCode: String, _ message: String) -> [String: Any] {
        return [
            "ok": false,
            "errorCode": errorCode,
            "error": message
        ]
    }

    private static func hasControlChars(_ value: String) -> Bool {
        for scalar in value.unicodeScalars {
            if scalar.value < 0x20 || scalar.value == 0x7F {
                return true
            }
        }
        return false
    }

    private static func matchesRegex(_ value: String, pattern: String) -> Bool {
        return value.range(of: pattern, options: .regularExpression) != nil
    }

    private static func extractLowercaseExtension(_ fileName: String) -> String {
        guard let dotIdx = fileName.lastIndex(of: "."), dotIdx > fileName.startIndex else {
            return ""
        }
        let ext = String(fileName[dotIdx...]).lowercased()
        return ext.count > 1 ? ext : ""
    }

    internal static func isSafeBasename(_ fileName: String?, allowedExts: Set<String>) -> Bool {
        guard let name = fileName, !name.isEmpty, name.utf16.count <= 255 else {
            return false
        }
        if name.contains("/") || name.contains("\\") || name.contains("..") {
            return false
        }
        if hasControlChars(name) {
            return false
        }
        return allowedExts.contains(extractLowercaseExtension(name))
    }

    private static func startsWithMagic(_ data: Data, magic: [UInt8]) -> Bool {
        guard data.count >= magic.count else { return false }
        for i in 0..<magic.count {
            if data[data.index(data.startIndex, offsetBy: i)] != magic[i] {
                return false
            }
        }
        return true
    }

    internal static func matchesExtensionPairedMagic(_ ext: String, data: Data) -> Bool {
        if ext == ".docx" || ext == ".hwpx" {
            return startsWithMagic(data, magic: zipMagic)
        }
        if ext == ".hwp" {
            return startsWithMagic(data, magic: ole2Magic)
        }
        return false
    }

    private static func isValidAccountScopeHash(_ value: String?) -> Bool {
        guard let v = value else { return false }
        return v == "local-anon" || matchesRegex(v, pattern: accountScopeHexPattern)
    }

    private static func isValidAppId(_ value: String?) -> Bool {
        guard let v = value, matchesRegex(v, pattern: appIdPattern) else {
            return false
        }
        if v == "." || v.contains("..") || v.hasPrefix(".") || v.hasSuffix(".") {
            return false
        }
        return true
    }

    private static func isValidDocKey(_ value: String?) -> Bool {
        guard let v = value else { return false }
        return matchesRegex(v, pattern: docKeyPattern)
    }

    private static func isValidKeyPrefix(_ value: String?) -> Bool {
        guard let v = value else { return false }
        return matchesRegex(v, pattern: keyPrefixPattern)
    }

    /// Validates a raw UTF-8 relative sourcePath WITHOUT any NFC/NFD normalization or trimming.
    private static func isValidRawSourcePath(_ value: String?) -> Bool {
        guard let v = value, !v.isEmpty, v.utf16.count <= 512 else {
            return false
        }
        if v.hasPrefix("/") || v.contains("\\") {
            return false
        }
        if hasControlChars(v) {
            return false
        }
        for segment in v.split(separator: "/", omittingEmptySubsequences: false) {
            if segment == ".." {
                return false
            }
        }
        return true
    }

    internal static func parseOptionalDocRevision(_ obj: [String: Any], key: String) throws -> Int64? {
        guard let raw = obj[key], !(raw is NSNull) else {
            return nil
        }
        guard let parsed = parseSafeIntValue(raw) else {
            throw NSError(domain: "NaiaExtBridge", code: 1, userInfo: [NSLocalizedDescriptionKey: "\(key) must be a safe non-negative integer"])
        }
        return parsed
    }

    internal static func parseSafeIntValue(_ raw: Any?) -> Int64? {
        guard let raw = raw, !(raw is NSNull) else { return nil }
        if let num = raw as? NSNumber {
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                return nil
            }
            let d = num.doubleValue
            guard d.isFinite, d >= 0, floor(d) == d, d <= Double(maxSafeJsInt) else {
                return nil
            }
            return Int64(d)
        }
        if let i = raw as? Int {
            guard i >= 0, Int64(i) <= maxSafeJsInt else { return nil }
            return Int64(i)
        }
        if let i64 = raw as? Int64 {
            guard i64 >= 0, i64 <= maxSafeJsInt else { return nil }
            return i64
        }
        if let d = raw as? Double {
            guard d.isFinite, d >= 0, floor(d) == d, d <= Double(maxSafeJsInt) else {
                return nil
            }
            return Int64(d)
        }
        return nil
    }

    private static func randomHex(_ byteCount: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        let status = SecRandomCopyBytes(kSecRandomDefault, byteCount, &bytes)
        if status != errSecSuccess {
            for i in 0..<byteCount {
                bytes[i] = UInt8.random(in: 0...255)
            }
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    private static func sha256Hex(_ data: Data) -> String {
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private static func sha256HexUtf8Raw(_ input: String) -> String {
        return sha256Hex(Data(input.utf8))
    }

    private static func excludeFromBackup(_ url: URL) {
        var mutableUrl = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? mutableUrl.setResourceValues(values)
    }

    private static func syncDir(_ dirUrl: URL) throws {
        let fd = Darwin.open(dirUrl.path, O_RDONLY | O_EVTONLY)
        if fd < 0 {
            throw NSError(
                domain: NSPOSIXErrorDomain,
                code: Int(errno),
                userInfo: [NSLocalizedDescriptionKey: "Failed to open directory for fsync: \(dirUrl.path)"]
            )
        }
        defer { Darwin.close(fd) }
        if Darwin.fsync(fd) != 0 {
            throw NSError(
                domain: NSPOSIXErrorDomain,
                code: Int(errno),
                userInfo: [NSLocalizedDescriptionKey: "Directory fsync failed: \(dirUrl.path)"]
            )
        }
    }

    private static func writeFileDurableAtomic(dirUrl: URL, targetUrl: URL, data: Data, excludeBackup: Bool) throws {
        try FileManager.default.createDirectory(at: dirUrl, withIntermediateDirectories: true)
        if excludeBackup {
            excludeFromBackup(dirUrl)
        }

        let tmpUrl = dirUrl.appendingPathComponent(".tmp-\(UUID().uuidString)")
        var renamed = false
        defer {
            if !renamed {
                try? FileManager.default.removeItem(at: tmpUrl)
            }
        }

        let fd = Darwin.open(tmpUrl.path, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
        if fd < 0 {
            throw NSError(
                domain: NSPOSIXErrorDomain,
                code: Int(errno),
                userInfo: [NSLocalizedDescriptionKey: "Failed to open temp file for writing"]
            )
        }
        var writeError: Error? = nil
        data.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            var offset = 0
            while offset < data.count {
                let written = Darwin.write(fd, base.advanced(by: offset), data.count - offset)
                if written < 0 {
                    if errno == EINTR { continue }
                    writeError = NSError(
                        domain: NSPOSIXErrorDomain,
                        code: Int(errno),
                        userInfo: [NSLocalizedDescriptionKey: "Failed writing temp file"]
                    )
                    break
                }
                offset += written
            }
        }
        if writeError == nil && Darwin.fsync(fd) != 0 {
            writeError = NSError(
                domain: NSPOSIXErrorDomain,
                code: Int(errno),
                userInfo: [NSLocalizedDescriptionKey: "fsync failed on temp file"]
            )
        }
        Darwin.close(fd)

        if let err = writeError {
            throw err
        }
        if excludeBackup {
            excludeFromBackup(tmpUrl)
        }
        if Darwin.rename(tmpUrl.path, targetUrl.path) != 0 {
            throw NSError(
                domain: NSPOSIXErrorDomain,
                code: Int(errno),
                userInfo: [NSLocalizedDescriptionKey: "Atomic rename failed"]
            )
        }
        renamed = true
        if excludeBackup {
            excludeFromBackup(targetUrl)
        }
    }

    private enum ReadBoundedError: Error {
        case fileTooLarge
        case ioError(String)
    }

    private static func readBoundedFile(_ url: URL, maxBytes: Int) throws -> Data {
        guard let handle = try? FileHandle(forReadingFrom: url) else {
            throw ReadBoundedError.ioError("Unable to open file for reading")
        }
        defer { try? handle.close() }

        var result = Data()
        let chunkSize = 16 * 1024
        while true {
            let chunk: Data
            do {
                chunk = try handle.read(upToCount: chunkSize) ?? Data()
            } catch {
                throw ReadBoundedError.ioError(error.localizedDescription)
            }
            if chunk.isEmpty {
                break
            }
            if result.count + chunk.count > maxBytes {
                throw ReadBoundedError.fileTooLarge
            }
            result.append(chunk)
        }
        return result
    }

    private func retainDelegate(_ delegate: ExtBridgeDocumentPickerDelegate) -> UUID {
        let id = UUID()
        delegateLock.lock()
        activeDelegates[id] = delegate
        delegateLock.unlock()
        return id
    }

    private func releaseDelegate(_ id: UUID) {
        delegateLock.lock()
        activeDelegates.removeValue(forKey: id)
        delegateLock.unlock()
    }

    // -----------------------------------------------------------------------
    // 1. openFile (UIDocumentPickerViewController)
    // -----------------------------------------------------------------------

    @objc func openFile(_ call: CAPPluginCall) {
        var allowedExts = Set<String>()
        if let acceptArr = call.getArray("accept") as? [String], !acceptArr.isEmpty {
            for raw in acceptArr {
                let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                if Self.allowedOpenExts.contains(lower) {
                    allowedExts.insert(lower)
                }
            }
            if allowedExts.isEmpty {
                call.resolve(Self.errorResult("INVALID_FORMAT", "Unsupported accept extension list"))
                return
            }
        } else {
            allowedExts = Self.allowedOpenExts
        }

        var contentTypes: [UTType] = []
        if allowedExts.contains(".docx"), let docxType = UTType(filenameExtension: "docx") {
            contentTypes.append(docxType)
        }
        if allowedExts.contains(".hwpx"), let hwpxType = UTType(filenameExtension: "hwpx") {
            contentTypes.append(hwpxType)
        }
        if allowedExts.contains(".hwp"), let hwpType = UTType(filenameExtension: "hwp") {
            contentTypes.append(hwpType)
        }
        contentTypes.append(.data)
        contentTypes.append(.item)

        DispatchQueue.main.async { [weak self] in
            guard let self = self,
                  let viewController = self.bridge?.viewController,
                  viewController.viewIfLoaded?.window != nil,
                  viewController.presentedViewController == nil else {
                call.resolve(Self.errorResult("IO_ERROR", "Host view controller is unavailable or already presenting another modal"))
                return
            }

            let picker = UIDocumentPickerViewController(forOpeningContentTypes: contentTypes, asCopy: true)
            picker.allowsMultipleSelection = false

            let settleLock = NSLock()
            var settled = false
            let settleOnce: (() -> Void) -> Void = { action in
                settleLock.lock()
                if settled {
                    settleLock.unlock()
                    return
                }
                settled = true
                settleLock.unlock()
                action()
            }

            var delegateId: UUID?
            let delegate = ExtBridgeDocumentPickerDelegate(
                onPick: { [weak self] urls in
                    settleOnce {
                        if let id = delegateId {
                            self?.releaseDelegate(id)
                        }
                        guard let pickedUrl = urls.first else {
                            call.resolve(Self.errorResult("CANCELLED", "No file selected"))
                            return
                        }
                        self?.ioQueue.async {
                            defer {
                                try? FileManager.default.removeItem(at: pickedUrl)
                            }
                            let fileName = pickedUrl.lastPathComponent
                            let ext = Self.extractLowercaseExtension(fileName)
                            if !allowedExts.contains(ext) {
                                call.resolve(Self.errorResult("INVALID_FORMAT", "Selected file extension is not permitted: \(fileName)"))
                                return
                            }
                            let data: Data
                            do {
                                data = try Self.readBoundedFile(pickedUrl, maxBytes: Self.maxBytes)
                            } catch ReadBoundedError.fileTooLarge {
                                call.resolve(Self.errorResult("FILE_TOO_LARGE", "Selected file exceeds 25 MiB limit"))
                                return
                            } catch {
                                call.resolve(Self.errorResult("IO_ERROR", "Failed reading selected file: \(error.localizedDescription)"))
                                return
                            }

                            if data.isEmpty {
                                call.resolve(Self.errorResult("IO_ERROR", "Selected file is empty"))
                                return
                            }
                            if !Self.matchesExtensionPairedMagic(ext, data: data) {
                                call.resolve(Self.errorResult("INVALID_FORMAT", "File magic bytes do not match extension \(ext)"))
                                return
                            }

                            call.resolve([
                                "ok": true,
                                "fileName": fileName,
                                "bytesBase64": data.base64EncodedString(),
                                "source": "local-file",
                                "sourcePath": NSNull()
                            ])
                        }
                    }
                },
                onCancel: { [weak self] in
                    settleOnce {
                        if let id = delegateId {
                            self?.releaseDelegate(id)
                        }
                        call.resolve(Self.errorResult("CANCELLED", "User cancelled file picker"))
                    }
                }
            )
            delegateId = self.retainDelegate(delegate)
            picker.delegate = delegate
            viewController.present(picker, animated: true) { [weak self, weak picker] in
                if picker?.presentingViewController == nil {
                    settleOnce {
                        if let id = delegateId {
                            self?.releaseDelegate(id)
                        }
                        call.resolve(Self.errorResult("IO_ERROR", "Failed to present iOS file picker"))
                    }
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // 2. atomic_export saveCopy (stageAtomicExport / presentAtomicExport / cleanupAtomicExport)
    // -----------------------------------------------------------------------

    private func pruneExpiredStagedExportsLocked(nowMs: Int64) {
        var remainingOrder: [String] = []
        for id in stagedExportOrder {
            guard let session = stagedExports[id] else { continue }
            if session.state == .staged && nowMs - session.createdAtMs > Self.stageTtlMs {
                stagedExports.removeValue(forKey: id)
                try? FileManager.default.removeItem(at: session.dirUrl)
            } else {
                remainingOrder.append(id)
            }
        }
        stagedExportOrder = remainingOrder
    }

    @objc func stageAtomicExport(_ call: CAPPluginCall) {
        let fileName = call.getString("fileName")
        guard Self.isSafeBasename(fileName, allowedExts: Self.allowedSaveExts), let safeFileName = fileName else {
            call.resolve(Self.errorResult("INVALID_NAME", "Invalid save fileName; expected safe .docx or .hwpx basename"))
            return
        }

        let docRevision: Int64?
        do {
            let rawDict = (call.jsObjectRepresentation as? [String: Any]) ?? [:]
            docRevision = try Self.parseOptionalDocRevision(rawDict, key: "docRevision")
        } catch {
            call.resolve(Self.errorResult("INVALID_REVISION", error.localizedDescription))
            return
        }

        guard let b64 = call.getString("bytesBase64"),
              !b64.isEmpty,
              let data = Data(base64Encoded: b64),
              !data.isEmpty else {
            call.resolve(Self.errorResult("IO_ERROR", "Invalid or empty bytesBase64 payload"))
            return
        }
        if data.count > Self.maxBytes {
            call.resolve(Self.errorResult("FILE_TOO_LARGE", "Save payload exceeds 25 MiB limit"))
            return
        }
        if !Self.startsWithMagic(data, magic: Self.zipMagic) {
            call.resolve(Self.errorResult("INVALID_FORMAT", "Save payload must have valid ZIP magic bytes"))
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            guard let cachesDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
                call.resolve(Self.errorResult("IO_ERROR", "iOS caches directory unavailable"))
                return
            }

            let stageId = Self.randomHex(16)
            let stageRoot = cachesDir.appendingPathComponent(Self.extExportStageDirName, isDirectory: true)
            let dirUrl = stageRoot.appendingPathComponent(stageId, isDirectory: true)
            let fileUrl = dirUrl.appendingPathComponent(safeFileName, isDirectory: false)

            do {
                try FileManager.default.createDirectory(at: stageRoot, withIntermediateDirectories: true)
                Self.excludeFromBackup(stageRoot)
                try Self.writeFileDurableAtomic(dirUrl: dirUrl, targetUrl: fileUrl, data: data, excludeBackup: true)
            } catch {
                try? FileManager.default.removeItem(at: dirUrl)
                call.resolve(Self.errorResult("IO_ERROR", "Failed staging atomic export: \(error.localizedDescription)"))
                return
            }

            let now = Self.nowMs()
            self.stageLock.lock()
            self.pruneExpiredStagedExportsLocked(nowMs: now)
            while self.stagedExports.count >= Self.maxStagedExports {
                if let oldestIdx = self.stagedExportOrder.firstIndex(where: { self.stagedExports[$0]?.state == .staged }) {
                    let victimId = self.stagedExportOrder.remove(at: oldestIdx)
                    if let victim = self.stagedExports.removeValue(forKey: victimId) {
                        try? FileManager.default.removeItem(at: victim.dirUrl)
                    }
                } else {
                    break
                }
            }
            self.stagedExports[stageId] = StagedExportSession(
                stageId: stageId,
                dirUrl: dirUrl,
                fileUrl: fileUrl,
                docRevision: docRevision,
                createdAtMs: now,
                state: .staged
            )
            self.stagedExportOrder.append(stageId)
            self.stageLock.unlock()

            // Strictly staged only — DO NOT present OS picker yet.
            call.resolve([
                "ok": true,
                "stageId": stageId
            ])
        }
    }

    private func removeStagedExportAndCleanup(_ stageId: String) {
        stageLock.lock()
        let removed = stagedExports.removeValue(forKey: stageId)
        stagedExportOrder.removeAll { $0 == stageId }
        stageLock.unlock()
        if let session = removed {
            try? FileManager.default.removeItem(at: session.dirUrl)
        }
    }

    internal func registerStagedExportSession(
        stageId: String,
        dirUrl: URL,
        fileUrl: URL,
        docRevision: Int64?,
        createdAtMs: Int64
    ) {
        stageLock.lock()
        stagedExports[stageId] = StagedExportSession(
            stageId: stageId,
            dirUrl: dirUrl,
            fileUrl: fileUrl,
            docRevision: docRevision,
            createdAtMs: createdAtMs,
            state: .staged
        )
        stagedExportOrder.append(stageId)
        stageLock.unlock()
    }

    internal func presentStagedExport(
        stageId: String,
        from hostViewController: UIViewController?,
        nowMs: Int64 = NaiaExtBridgePlugin.nowMs(),
        resolve: @escaping ([String: Any]) -> Void
    ) {
        stageLock.lock()
        guard var session = stagedExports[stageId] else {
            stageLock.unlock()
            resolve(Self.errorResult("CANCELLED", "Staged export session not found"))
            return
        }
        if session.state == .presenting {
            stageLock.unlock()
            resolve(Self.errorResult("ALREADY_PRESENTING", "Picker already presenting; user must cancel in OS picker"))
            return
        }
        if nowMs - session.createdAtMs > Self.stageTtlMs {
            stagedExports.removeValue(forKey: stageId)
            stagedExportOrder.removeAll { $0 == stageId }
            stageLock.unlock()
            try? FileManager.default.removeItem(at: session.dirUrl)
            resolve(Self.errorResult("CANCELLED", "Staged export session expired"))
            return
        }
        session.state = .presenting
        stagedExports[stageId] = session
        stageLock.unlock()

        let presentOnMain: () -> Void = { [weak self] in
            guard let self = self,
                  let viewController = hostViewController,
                  viewController.viewIfLoaded?.window != nil,
                  viewController.presentedViewController == nil else {
                self?.removeStagedExportAndCleanup(stageId)
                resolve(Self.errorResult("IO_ERROR", "Host view controller is unavailable or already presenting another modal"))
                return
            }

            let picker = UIDocumentPickerViewController(forExporting: [session.fileUrl], asCopy: true)

            let settleLock = NSLock()
            var settled = false
            let settleOnce: (() -> Void) -> Void = { action in
                settleLock.lock()
                if settled {
                    settleLock.unlock()
                    return
                }
                settled = true
                settleLock.unlock()
                action()
            }

            var delegateId: UUID?
            let delegate = ExtBridgeDocumentPickerDelegate(
                onPick: { [weak self] urls in
                    settleOnce {
                        if let id = delegateId {
                            self?.releaseDelegate(id)
                        }
                        self?.removeStagedExportAndCleanup(stageId)
                        var res: [String: Any] = [
                            "ok": true,
                            "confirmed": true,
                            "savedPath": urls.first?.absoluteString ?? session.fileUrl.lastPathComponent
                        ]
                        if let rev = session.docRevision {
                            res["docRevision"] = rev
                        }
                        resolve(res)
                    }
                },
                onCancel: { [weak self] in
                    settleOnce {
                        if let id = delegateId {
                            self?.releaseDelegate(id)
                        }
                        self?.removeStagedExportAndCleanup(stageId)
                        resolve(Self.errorResult("CANCELLED", "User cancelled export picker"))
                    }
                }
            )
            delegateId = self.retainDelegate(delegate)
            picker.delegate = delegate
            viewController.present(picker, animated: true) { [weak self, weak picker] in
                if picker?.presentingViewController == nil {
                    settleOnce {
                        if let id = delegateId {
                            self?.releaseDelegate(id)
                        }
                        self?.removeStagedExportAndCleanup(stageId)
                        resolve(Self.errorResult("IO_ERROR", "Failed to present iOS export picker"))
                    }
                }
            }
        }

        if Thread.isMainThread {
            presentOnMain()
        } else {
            DispatchQueue.main.async(execute: presentOnMain)
        }
    }

    @objc func presentAtomicExport(_ call: CAPPluginCall) {
        guard let stageId = call.getString("stageId"), !stageId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.resolve(Self.errorResult("CANCELLED", "Missing stageId"))
            return
        }
        presentStagedExport(stageId: stageId, from: self.bridge?.viewController) { result in
            call.resolve(result)
        }
    }

    @objc func cleanupAtomicExport(_ call: CAPPluginCall) {
        guard let stageId = call.getString("stageId"), !stageId.isEmpty else {
            call.resolve(["ok": true])
            return
        }

        stageLock.lock()
        if let existing = stagedExports[stageId] {
            if existing.state == .presenting {
                stageLock.unlock()
                // NEVER fake CANCELLED while OS picker is already presenting!
                call.resolve(Self.errorResult("ALREADY_PRESENTING", "Picker already presenting; user must cancel in OS picker"))
                return
            }
            stagedExports.removeValue(forKey: stageId)
            stagedExportOrder.removeAll { $0 == stageId }
            stageLock.unlock()
            try? FileManager.default.removeItem(at: existing.dirUrl)
            call.resolve(["ok": true])
            return
        }
        stageLock.unlock()
        call.resolve(["ok": true])
    }

    // -----------------------------------------------------------------------
    // 3. shareFile (UIActivityViewController + iPad popover anchor)
    // -----------------------------------------------------------------------

    @objc func shareFile(_ call: CAPPluginCall) {
        let fileName = call.getString("fileName")
        guard Self.isSafeBasename(fileName, allowedExts: Self.allowedShareExts), let safeFileName = fileName else {
            call.resolve(Self.errorResult("INVALID_NAME", "Invalid share fileName; expected safe .docx, .hwpx, or .hwp basename"))
            return
        }

        guard let b64 = call.getString("bytesBase64"),
              !b64.isEmpty,
              let data = Data(base64Encoded: b64),
              !data.isEmpty else {
            call.resolve(Self.errorResult("IO_ERROR", "Invalid or empty bytesBase64 payload"))
            return
        }
        if data.count > Self.maxBytes {
            call.resolve(Self.errorResult("FILE_TOO_LARGE", "Share payload exceeds 25 MiB limit"))
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let shareRoot = FileManager.default.temporaryDirectory.appendingPathComponent(Self.extShareDirName, isDirectory: true)
            let shareDir = shareRoot.appendingPathComponent(UUID().uuidString, isDirectory: true)
            let fileUrl = shareDir.appendingPathComponent(safeFileName, isDirectory: false)

            do {
                try Self.writeFileDurableAtomic(dirUrl: shareDir, targetUrl: fileUrl, data: data, excludeBackup: true)
            } catch {
                try? FileManager.default.removeItem(at: shareDir)
                call.resolve(Self.errorResult("IO_ERROR", "Failed staging share file: \(error.localizedDescription)"))
                return
            }

            DispatchQueue.main.async { [weak self] in
                guard let self = self,
                      let viewController = self.bridge?.viewController,
                      viewController.viewIfLoaded?.window != nil,
                      viewController.presentedViewController == nil else {
                    try? FileManager.default.removeItem(at: shareDir)
                    call.resolve(Self.errorResult("IO_ERROR", "Host view controller is unavailable or already presenting another modal"))
                    return
                }

                let activityVC = UIActivityViewController(activityItems: [fileUrl], applicationActivities: nil)
                if let popover = activityVC.popoverPresentationController {
                    popover.sourceView = viewController.view
                    popover.sourceRect = CGRect(
                        x: viewController.view.bounds.midX,
                        y: viewController.view.bounds.midY,
                        width: 0,
                        height: 0
                    )
                    popover.permittedArrowDirections = []
                }

                let settleLock = NSLock()
                var settled = false
                let settleOnce: (() -> Void) -> Void = { action in
                    settleLock.lock()
                    if settled {
                        settleLock.unlock()
                        return
                    }
                    settled = true
                    settleLock.unlock()
                    action()
                }

                activityVC.completionWithItemsHandler = { _, completed, _, error in
                    settleOnce {
                        try? FileManager.default.removeItem(at: shareDir)
                        if completed {
                            call.resolve([
                                "ok": true,
                                "shared": true,
                                "completionStatus": "completed"
                            ])
                        } else if let err = error {
                            call.resolve(Self.errorResult("IO_ERROR", err.localizedDescription))
                        } else {
                            call.resolve(Self.errorResult("CANCELLED", "User cancelled share sheet"))
                        }
                    }
                }

                viewController.present(activityVC, animated: true) { [weak activityVC] in
                    if activityVC?.presentingViewController == nil {
                        settleOnce {
                            try? FileManager.default.removeItem(at: shareDir)
                            call.resolve(Self.errorResult("IO_ERROR", "Failed to present iOS share sheet"))
                        }
                    }
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // 4. draftSync (7 cohesive methods under applicationSupportDirectory/ext-drafts/)
    // -----------------------------------------------------------------------

    private static func getDraftsRootDir() throws -> URL {
        guard let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            throw NSError(domain: "NaiaExtBridge", code: 2, userInfo: [NSLocalizedDescriptionKey: "applicationSupportDirectory unavailable"])
        }
        let root = appSupport.appendingPathComponent(extDraftsDirName, isDirectory: true)
        if !FileManager.default.fileExists(atPath: root.path) {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        }
        excludeFromBackup(root)
        return root
    }

    private static func getAccountDir(_ accountScopeHash: String) throws -> URL {
        return try getDraftsRootDir().appendingPathComponent(accountScopeHash, isDirectory: true)
    }

    private static func getAppDraftDir(accountScopeHash: String, appId: String) throws -> URL {
        return try getAccountDir(accountScopeHash).appendingPathComponent(appId, isDirectory: true)
    }

    private static func readEnvelopeFile(_ jsonUrl: URL) -> DraftEnvelope? {
        guard let raw = try? readBoundedFile(jsonUrl, maxBytes: 1024 * 1024),
              let parsed = try? JSONSerialization.jsonObject(with: raw, options: []) as? [String: Any],
              let record = parsed["record"] as? [String: Any],
              let blobFile = parsed["blobFile"] as? String,
              let bytesSha256 = parsed["bytesSha256"] as? String,
              !blobFile.isEmpty,
              !bytesSha256.isEmpty else {
            return nil
        }
        if blobFile.contains("/") || blobFile.contains("\\") || blobFile.contains("..") {
            return nil
        }
        guard let docKey = record["docKey"] as? String, isValidDocKey(docKey) else {
            return nil
        }
        let savedAtMs = (record["savedAtMs"] as? NSNumber)?.int64Value ?? 0
        let lastAccessedAtMs = (parsed["lastAccessedAtMs"] as? NSNumber)?.int64Value ?? savedAtMs
        let byteLength = (record["byteLength"] as? NSNumber)?.int64Value ?? 0
        return DraftEnvelope(
            record: record,
            blobFile: blobFile,
            bytesSha256: bytesSha256,
            savedAtMs: savedAtMs,
            lastAccessedAtMs: lastAccessedAtMs,
            docKey: docKey,
            byteLength: byteLength,
            jsonUrl: jsonUrl
        )
    }

    private static func loadAndPruneAppEnvelopes(appDir: URL, nowMs: Int64) -> [DraftEnvelope] {
        var live: [DraftEnvelope] = []
        guard let items = try? FileManager.default.contentsOfDirectory(at: appDir, includingPropertiesForKeys: nil) else {
            return live
        }
        for url in items where url.pathExtension == "json" {
            guard let env = readEnvelopeFile(url) else { continue }
            if nowMs - env.savedAtMs > ttlMs {
                try? FileManager.default.removeItem(at: url)
                try? FileManager.default.removeItem(at: appDir.appendingPathComponent(env.blobFile))
                continue
            }
            live.append(env)
        }
        return live
    }

    /// Sweeps unreferenced `.bin` blobs ONLY after `syncDir(appDir)` succeeds.
    private static func sweepStaleBlobsAfterDirSync(appDir: URL, liveEnvelopes: [DraftEnvelope]) {
        guard FileManager.default.fileExists(atPath: appDir.path) else { return }
        do {
            try syncDir(appDir)
        } catch {
            return
        }
        let referenced = Set(liveEnvelopes.map { $0.blobFile })
        guard let items = try? FileManager.default.contentsOfDirectory(at: appDir, includingPropertiesForKeys: nil) else {
            return
        }
        for url in items where url.pathExtension == "bin" && !referenced.contains(url.lastPathComponent) {
            try? FileManager.default.removeItem(at: url)
        }
    }

    private static func countJsonFilesRecursive(at url: URL) -> Int {
        guard FileManager.default.fileExists(atPath: url.path) else { return 0 }
        guard let enumerator = FileManager.default.enumerator(at: url, includingPropertiesForKeys: nil) else {
            return 0
        }
        var count = 0
        for case let fileUrl as URL in enumerator {
            if fileUrl.pathExtension == "json" {
                count += 1
            }
        }
        return count
    }

    internal static func validateRecordMetadata(_ record: [String: Any]?) -> (errorCode: String, message: String)? {
        guard let record = record else {
            return ("INVALID_KEY", "Missing record metadata")
        }
        guard let docKey = record["docKey"] as? String, isValidDocKey(docKey) else {
            return ("INVALID_KEY", "Invalid docKey")
        }
        if let rawSourcePath = record["sourcePath"], !(rawSourcePath is NSNull) {
            guard let sourcePath = rawSourcePath as? String, isValidRawSourcePath(sourcePath) else {
                return ("INVALID_NAME", "Invalid raw sourcePath")
            }
        }
        guard parseSafeIntValue(record["docRevision"]) != nil else {
            return ("INVALID_REVISION", "docRevision must be a safe non-negative integer")
        }
        return nil
    }

    @objc func draftProbe(_ call: CAPPluginCall) {
        let accountScopeHash = call.getString("accountScopeHash")
        let appId = call.getString("appId")
        guard Self.isValidAccountScopeHash(accountScopeHash), Self.isValidAppId(appId) else {
            call.reject("Invalid accountScopeHash or appId", "INVALID_KEY")
            return
        }

        call.resolve([
            "available": true,
            "maxBytesPerSnapshot": Self.maxBytes,
            "maxSnapshots": Self.defaultMaxSnapshots,
            "ttlDays": Self.defaultTtlDays
        ])
    }

    internal static func draftGetInDir(appDir: URL, docKey: String, nowMs: Int64) throws -> (record: [String: Any], bytes: Data)? {
        let leaf = sha256HexUtf8Raw(docKey)
        let jsonUrl = appDir.appendingPathComponent("\(leaf).json")
        if !FileManager.default.fileExists(atPath: jsonUrl.path) {
            return nil
        }
        guard let env = readEnvelopeFile(jsonUrl) else {
            throw DraftStoreError(errorCode: "IO_ERROR", message: "Corrupted draft envelope")
        }
        if nowMs - env.savedAtMs > ttlMs {
            try? FileManager.default.removeItem(at: jsonUrl)
            try? FileManager.default.removeItem(at: appDir.appendingPathComponent(env.blobFile))
            return nil
        }
        let blobUrl = appDir.appendingPathComponent(env.blobFile)
        let bytes: Data
        do {
            bytes = try readBoundedFile(blobUrl, maxBytes: maxBytes)
        } catch {
            throw DraftStoreError(errorCode: "IO_ERROR", message: "Failed reading draft blob: \(error.localizedDescription)")
        }
        let actualSha = sha256Hex(bytes)
        if actualSha != env.bytesSha256 {
            throw DraftStoreError(errorCode: "IO_ERROR", message: "Draft blob SHA-256 verification failed")
        }
        // Best-effort atomic update of lastAccessedAtMs for true LRU without mutating record.savedAtMs.
        let updatedLastAccessedAtMs = max(env.lastAccessedAtMs, nowMs)
        if updatedLastAccessedAtMs != env.lastAccessedAtMs {
            let touchedEnvelope: [String: Any] = [
                "record": env.record,
                "blobFile": env.blobFile,
                "bytesSha256": env.bytesSha256,
                "lastAccessedAtMs": updatedLastAccessedAtMs
            ]
            if let touchedData = try? JSONSerialization.data(withJSONObject: touchedEnvelope, options: []) {
                do {
                    try writeFileDurableAtomic(dirUrl: appDir, targetUrl: jsonUrl, data: touchedData, excludeBackup: true)
                    try syncDir(appDir)
                } catch {
                    // Best-effort: never fail a valid draftGet read if access-time persistence fails.
                }
            }
        }
        return (record: env.record, bytes: bytes)
    }

    internal static func draftListInDir(appDir: URL, keyPrefix: String?, nowMs: Int64) -> [[String: Any]] {
        let live = loadAndPruneAppEnvelopes(appDir: appDir, nowMs: nowMs)
        sweepStaleBlobsAfterDirSync(appDir: appDir, liveEnvelopes: live)

        return live
            .filter { keyPrefix == nil || $0.docKey.hasPrefix(keyPrefix!) }
            .sorted {
                if $0.savedAtMs != $1.savedAtMs {
                    return $0.savedAtMs > $1.savedAtMs
                }
                return $0.docKey < $1.docKey
            }
            .map { $0.record }
    }

    internal static func draftPutInDir(
        appDir: URL,
        recordObj: [String: Any],
        bytes: Data,
        nowMs: Int64
    ) throws -> Int64 {
        if let err = validateRecordMetadata(recordObj) {
            throw DraftStoreError(errorCode: err.errorCode, message: err.message)
        }
        var storedRecord = recordObj
        guard let docKey = storedRecord["docKey"] as? String else {
            throw DraftStoreError(errorCode: "INVALID_KEY", message: "Missing record metadata")
        }
        if bytes.isEmpty {
            throw DraftStoreError(errorCode: "IO_ERROR", message: "Draft bytesBase64 must be non-empty")
        }
        if bytes.count > maxBytes {
            throw DraftStoreError(errorCode: "PAYLOAD_TOO_LARGE", message: "Draft snapshot exceeds 25 MiB limit")
        }

        try FileManager.default.createDirectory(at: appDir, withIntermediateDirectories: true)
        excludeFromBackup(appDir)

        let live = loadAndPruneAppEnvelopes(appDir: appDir, nowMs: nowMs)

        var otherBytes: Int64 = 0
        var otherEntries: [DraftEnvelope] = []
        for env in live {
            if env.docKey != docKey {
                otherBytes += max(0, env.byteLength)
                otherEntries.append(env)
            }
        }
        if otherBytes + Int64(bytes.count) > appQuotaBytes {
            throw DraftStoreError(errorCode: "QUOTA_EXCEEDED", message: "Draft storage quota exceeded (128 MiB per app)")
        }

        let leaf = sha256HexUtf8Raw(docKey)
        let jsonUrl = appDir.appendingPathComponent("\(leaf).json")
        let prevEnv = FileManager.default.fileExists(atPath: jsonUrl.path) ? readEnvelopeFile(jsonUrl) : nil
        let previousBlobName = prevEnv?.blobFile

        let incomingSavedAt = (storedRecord["savedAtMs"] as? NSNumber)?.int64Value ?? 0
        let savedAtMs = incomingSavedAt > 0 ? incomingSavedAt : nowMs
        storedRecord["savedAtMs"] = savedAtMs
        storedRecord["byteLength"] = bytes.count

        let lastAccessedAtMs = max(savedAtMs, nowMs)
        let bytesSha256 = sha256Hex(bytes)
        let newBlobName = "\(leaf)-\(randomHex(16)).bin"
        let newBlobUrl = appDir.appendingPathComponent(newBlobName)

        let envelopeObj: [String: Any] = [
            "record": storedRecord,
            "blobFile": newBlobName,
            "bytesSha256": bytesSha256,
            "lastAccessedAtMs": lastAccessedAtMs
        ]
        let envelopeData = try JSONSerialization.data(withJSONObject: envelopeObj, options: [])

        var metadataRenamed = false
        do {
            try writeFileDurableAtomic(dirUrl: appDir, targetUrl: newBlobUrl, data: bytes, excludeBackup: true)
            try syncDir(appDir)
            try writeFileDurableAtomic(dirUrl: appDir, targetUrl: jsonUrl, data: envelopeData, excludeBackup: true)
            metadataRenamed = true
        } catch {
            if !metadataRenamed {
                try? FileManager.default.removeItem(at: newBlobUrl)
            }
            throw DraftStoreError(errorCode: "IO_ERROR", message: "Failed writing draft snapshot: \(error.localizedDescription)")
        }

        // Separate post-rename syncDir: if this fails, keep BOTH new & previous blobs.
        do {
            try syncDir(appDir)
        } catch {
            throw DraftStoreError(errorCode: "IO_ERROR", message: "Post-rename directory sync failed: \(error.localizedDescription)")
        }

        // Only after post-rename syncDir succeeds: remove previous blob & enforce LRU.
        if let prevName = previousBlobName, prevName != newBlobName {
            try? FileManager.default.removeItem(at: appDir.appendingPathComponent(prevName))
        }

        if otherEntries.count + 1 > defaultMaxSnapshots {
            otherEntries.sort {
                if $0.lastAccessedAtMs != $1.lastAccessedAtMs {
                    return $0.lastAccessedAtMs > $1.lastAccessedAtMs
                }
                if $0.savedAtMs != $1.savedAtMs {
                    return $0.savedAtMs > $1.savedAtMs
                }
                return $0.docKey < $1.docKey
            }
            let keepCount = max(0, defaultMaxSnapshots - 1)
            if otherEntries.count > keepCount {
                for i in keepCount..<otherEntries.count {
                    let victim = otherEntries[i]
                    try? FileManager.default.removeItem(at: victim.jsonUrl)
                    try? FileManager.default.removeItem(at: appDir.appendingPathComponent(victim.blobFile))
                }
            }
        }

        let refreshed = loadAndPruneAppEnvelopes(appDir: appDir, nowMs: nowMs)
        sweepStaleBlobsAfterDirSync(appDir: appDir, liveEnvelopes: refreshed)
        return savedAtMs
    }

    @objc func draftGet(_ call: CAPPluginCall) {
        guard let accountScopeHash = call.getString("accountScopeHash"),
              let appId = call.getString("appId"),
              let docKey = call.getString("docKey"),
              Self.isValidAccountScopeHash(accountScopeHash),
              Self.isValidAppId(appId),
              Self.isValidDocKey(docKey) else {
            call.reject("Invalid draftGet key parameters", "INVALID_KEY")
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            self.draftLock.lock()
            defer { self.draftLock.unlock() }

            do {
                let appDir = try Self.getAppDraftDir(accountScopeHash: accountScopeHash, appId: appId)
                guard let result = try Self.draftGetInDir(appDir: appDir, docKey: docKey, nowMs: Self.nowMs()) else {
                    call.resolve(["record": NSNull()])
                    return
                }
                call.resolve([
                    "record": result.record,
                    "bytesBase64": result.bytes.base64EncodedString()
                ])
            } catch let err as DraftStoreError {
                call.reject(err.message, err.errorCode)
            } catch {
                call.reject("draftGet failed: \(error.localizedDescription)", "IO_ERROR")
            }
        }
    }

    @objc func draftList(_ call: CAPPluginCall) {
        guard let accountScopeHash = call.getString("accountScopeHash"),
              let appId = call.getString("appId"),
              Self.isValidAccountScopeHash(accountScopeHash),
              Self.isValidAppId(appId) else {
            call.reject("Invalid accountScopeHash or appId", "INVALID_KEY")
            return
        }
        let keyPrefix = call.getString("keyPrefix")
        if let prefix = keyPrefix, !Self.isValidKeyPrefix(prefix) {
            call.reject("Invalid keyPrefix", "INVALID_KEY")
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            self.draftLock.lock()
            defer { self.draftLock.unlock() }

            do {
                let appDir = try Self.getAppDraftDir(accountScopeHash: accountScopeHash, appId: appId)
                let matched = Self.draftListInDir(appDir: appDir, keyPrefix: keyPrefix, nowMs: Self.nowMs())
                call.resolve(["records": matched])
            } catch {
                call.reject("draftList failed: \(error.localizedDescription)", "IO_ERROR")
            }
        }
    }

    @objc func draftPut(_ call: CAPPluginCall) {
        guard let accountScopeHash = call.getString("accountScopeHash"),
              let appId = call.getString("appId"),
              Self.isValidAccountScopeHash(accountScopeHash),
              Self.isValidAppId(appId) else {
            call.reject("Invalid accountScopeHash or appId", "INVALID_KEY")
            return
        }
        let recordObj = call.getObject("record") as? [String: Any]
        if let err = Self.validateRecordMetadata(recordObj) {
            call.reject(err.message, err.errorCode)
            return
        }
        guard let validRecord = recordObj else {
            call.reject("Missing record metadata", "INVALID_KEY")
            return
        }

        guard let b64 = call.getString("bytesBase64"),
              !b64.isEmpty,
              let bytes = Data(base64Encoded: b64),
              !bytes.isEmpty else {
            call.reject("Draft bytesBase64 must be non-empty", "IO_ERROR")
            return
        }
        if bytes.count > Self.maxBytes {
            call.reject("Draft snapshot exceeds 25 MiB limit", "PAYLOAD_TOO_LARGE")
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            self.draftLock.lock()
            defer { self.draftLock.unlock() }

            do {
                let appDir = try Self.getAppDraftDir(accountScopeHash: accountScopeHash, appId: appId)
                let savedAtMs = try Self.draftPutInDir(
                    appDir: appDir,
                    recordObj: validRecord,
                    bytes: bytes,
                    nowMs: Self.nowMs()
                )
                call.resolve(["savedAtMs": savedAtMs])
            } catch let err as DraftStoreError {
                call.reject(err.message, err.errorCode)
            } catch {
                call.reject("draftPut failed: \(error.localizedDescription)", "IO_ERROR")
            }
        }
    }

    @objc func draftDiscard(_ call: CAPPluginCall) {
        guard let accountScopeHash = call.getString("accountScopeHash"),
              let appId = call.getString("appId"),
              let docKey = call.getString("docKey"),
              Self.isValidAccountScopeHash(accountScopeHash),
              Self.isValidAppId(appId),
              Self.isValidDocKey(docKey) else {
            call.reject("Invalid draftDiscard parameters", "INVALID_KEY")
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            self.draftLock.lock()
            defer { self.draftLock.unlock() }

            do {
                let appDir = try Self.getAppDraftDir(accountScopeHash: accountScopeHash, appId: appId)
                let leaf = Self.sha256HexUtf8Raw(docKey)
                let jsonUrl = appDir.appendingPathComponent("\(leaf).json")
                var discarded = false
                if FileManager.default.fileExists(atPath: jsonUrl.path) {
                    let env = Self.readEnvelopeFile(jsonUrl)
                    try? FileManager.default.removeItem(at: jsonUrl)
                    discarded = true
                    if let blobFile = env?.blobFile {
                        try? FileManager.default.removeItem(at: appDir.appendingPathComponent(blobFile))
                    }
                    try? Self.syncDir(appDir)
                }
                call.resolve(["discarded": discarded])
            } catch {
                call.reject("draftDiscard failed: \(error.localizedDescription)", "IO_ERROR")
            }
        }
    }

    @objc func purgeApp(_ call: CAPPluginCall) {
        guard let accountScopeHash = call.getString("accountScopeHash"),
              let appId = call.getString("appId"),
              Self.isValidAccountScopeHash(accountScopeHash),
              Self.isValidAppId(appId) else {
            call.reject("Invalid purgeApp parameters", "INVALID_KEY")
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            self.draftLock.lock()
            defer { self.draftLock.unlock() }

            do {
                let appDir = try Self.getAppDraftDir(accountScopeHash: accountScopeHash, appId: appId)
                let removed = Self.countJsonFilesRecursive(at: appDir)
                if FileManager.default.fileExists(atPath: appDir.path) {
                    try FileManager.default.removeItem(at: appDir)
                }
                call.resolve(["removed": removed])
            } catch {
                call.reject("purgeApp failed: \(error.localizedDescription)", "IO_ERROR")
            }
        }
    }

    @objc func purgeAccount(_ call: CAPPluginCall) {
        guard let accountScopeHash = call.getString("accountScopeHash"),
              Self.isValidAccountScopeHash(accountScopeHash) else {
            call.reject("Invalid purgeAccount accountScopeHash", "INVALID_KEY")
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            self.draftLock.lock()
            defer { self.draftLock.unlock() }

            do {
                let accountDir = try Self.getAccountDir(accountScopeHash)
                let removed = Self.countJsonFilesRecursive(at: accountDir)
                if FileManager.default.fileExists(atPath: accountDir.path) {
                    try FileManager.default.removeItem(at: accountDir)
                }
                call.resolve(["removed": removed])
            } catch {
                call.reject("purgeAccount failed: \(error.localizedDescription)", "IO_ERROR")
            }
        }
    }
}

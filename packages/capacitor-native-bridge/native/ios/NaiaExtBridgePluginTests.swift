import XCTest
import UIKit
#if canImport(NaiaExtBridgeLib)
@testable import NaiaExtBridgeLib
#else
@testable import App
#endif

/// Executable XCTest suite for `NaiaExtBridgePlugin` (compiled and executed on
/// iOS Xcode CI runners).
final class NaiaExtBridgePluginTests: XCTestCase {
    private var tempDirs: [URL] = []

    override func tearDown() {
        for dir in tempDirs {
            try? FileManager.default.removeItem(at: dir)
        }
        tempDirs.removeAll()
        super.tearDown()
    }

    private func makeTempDir(_ prefix: String) throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("\(prefix)-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        tempDirs.append(dir)
        return dir
    }

    private func makeNewDocKey(_ index: Int) -> String {
        return String(format: "new:00000000-0000-4000-8000-%012d", index)
    }

    func testParseSafeIntValueAcceptsZeroAndOneAndRejectsCFBooleans() {
        XCTAssertEqual(NaiaExtBridgePlugin.parseSafeIntValue(NSNumber(value: 0)), 0)
        XCTAssertEqual(NaiaExtBridgePlugin.parseSafeIntValue(NSNumber(value: 1)), 1)
        XCTAssertNil(NaiaExtBridgePlugin.parseSafeIntValue(NSNumber(value: true)))
        XCTAssertNil(NaiaExtBridgePlugin.parseSafeIntValue(NSNumber(value: false)))
        XCTAssertNil(NaiaExtBridgePlugin.parseSafeIntValue(NSNumber(value: -1)))
        XCTAssertNil(NaiaExtBridgePlugin.parseSafeIntValue(NSNumber(value: 1.5)))
    }

    func testDraftPutEvictsLeastRecentlyUsedAfterDraftGetAndListsBySavedAtDesc() throws {
        let appDir = try makeTempDir("naia-ext-drafts-lru")
        let baseTime: Int64 = 1_700_000_000_000

        for i in 1...5 {
            let key = makeNewDocKey(i)
            let ts = baseTime + Int64(i) * 1_000
            let record: [String: Any] = [
                "docKey": key,
                "docRevision": NSNumber(value: i - 1),
                "savedAtMs": NSNumber(value: ts),
                "fileName": "draft-\(i).docx"
            ]
            let body = Data("draft-body-\(i)".utf8)
            _ = try NaiaExtBridgePlugin.draftPutInDir(
                appDir: appDir,
                recordObj: record,
                bytes: body,
                nowMs: ts
            )
        }

        // Read d1 (oldest-saved) at a later timestamp -> updates lastAccessedAtMs without changing savedAtMs.
        let key1 = makeNewDocKey(1)
        let key2 = makeNewDocKey(2)
        let readTime = baseTime + 10_000
        let read1 = try NaiaExtBridgePlugin.draftGetInDir(appDir: appDir, docKey: key1, nowMs: readTime)
        XCTAssertNotNil(read1)
        XCTAssertEqual((read1?.record["savedAtMs"] as? NSNumber)?.int64Value, baseTime + 1_000)
        XCTAssertEqual(read1?.bytes, Data("draft-body-1".utf8))

        // Put 6th draft -> must evict d2 (least recently used), NOT d1 (recently read).
        let key6 = makeNewDocKey(6)
        let put6Time = baseTime + 20_000
        let record6: [String: Any] = [
            "docKey": key6,
            "docRevision": NSNumber(value: 5),
            "savedAtMs": NSNumber(value: put6Time),
            "fileName": "draft-6.docx"
        ]
        _ = try NaiaExtBridgePlugin.draftPutInDir(
            appDir: appDir,
            recordObj: record6,
            bytes: Data("draft-body-6".utf8),
            nowMs: put6Time
        )

        XCTAssertNil(
            try NaiaExtBridgePlugin.draftGetInDir(appDir: appDir, docKey: key2, nowMs: put6Time + 100),
            "d2 (least recently used) must be evicted"
        )
        XCTAssertNotNil(
            try NaiaExtBridgePlugin.draftGetInDir(appDir: appDir, docKey: key1, nowMs: put6Time + 200),
            "d1 (recently read) must survive LRU eviction"
        )

        let listed = NaiaExtBridgePlugin.draftListInDir(appDir: appDir, keyPrefix: "new:", nowMs: put6Time + 300)
        XCTAssertEqual(listed.count, 5)
        XCTAssertEqual(listed[0]["docKey"] as? String, key6)
        XCTAssertEqual(listed[1]["docKey"] as? String, makeNewDocKey(5))
        XCTAssertEqual(listed[2]["docKey"] as? String, makeNewDocKey(4))
        XCTAssertEqual(listed[3]["docKey"] as? String, makeNewDocKey(3))
        XCTAssertEqual(listed[4]["docKey"] as? String, key1)
    }

    func testPresentAtomicExportRefusesOccupiedPresenterCleansUpTempDirAndResolvesIOError() throws {
        let stageDir = try makeTempDir("naia-ext-occupied-presenter")
        let fileUrl = stageDir.appendingPathComponent("report.docx")
        try Data([0x50, 0x4B, 0x03, 0x04]).write(to: fileUrl)
        XCTAssertTrue(FileManager.default.fileExists(atPath: stageDir.path))

        let window = UIWindow(frame: UIScreen.main.bounds)
        let hostVC = UIViewController()
        let modalVC = UIViewController()
        window.rootViewController = hostVC
        window.makeKeyAndVisible()
        hostVC.present(modalVC, animated: false)
        XCTAssertNotNil(hostVC.presentedViewController)

        let plugin = NaiaExtBridgePlugin()
        let nowMs: Int64 = 1_700_000_000_000
        plugin.registerStagedExportSession(
            stageId: "stage-occupied-1",
            dirUrl: stageDir,
            fileUrl: fileUrl,
            docRevision: 1,
            createdAtMs: nowMs
        )

        let exp = expectation(description: "presentStagedExport resolves IO_ERROR")
        var resolvedResult: [String: Any]?
        plugin.presentStagedExport(
            stageId: "stage-occupied-1",
            from: hostVC,
            nowMs: nowMs + 100
        ) { result in
            resolvedResult = result
            exp.fulfill()
        }
        waitForExpectations(timeout: 2.0)

        XCTAssertEqual(resolvedResult?["ok"] as? Bool, false)
        XCTAssertEqual(resolvedResult?["errorCode"] as? String, "IO_ERROR")
        XCTAssertFalse(
            FileManager.default.fileExists(atPath: stageDir.path),
            "Staged temp directory must be deleted when presentation is refused"
        )
    }
}

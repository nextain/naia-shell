import { describe, expect, it, vi } from "vitest";
import {
	type CapacitorNaiaExtBridgePlugin,
	type CapacitorWindowLike,
	createCapacitorExtBridgeClient,
	detectCapacitorExtBridgeSaveCommitMode,
	hasCompleteNativeExtBridgeDraftStore,
} from "../src/index.js";

function makeCompleteDraftMethods(): Pick<
	CapacitorNaiaExtBridgePlugin,
	| "draftProbe"
	| "draftGet"
	| "draftList"
	| "draftPut"
	| "draftDiscard"
	| "purgeApp"
	| "purgeAccount"
> {
	return {
		draftProbe: vi.fn(async () => ({
			available: true,
			maxBytesPerSnapshot: 26_214_400,
			maxSnapshots: 5,
			ttlDays: 7,
		})),
		draftGet: vi.fn(async () => ({ record: null })),
		draftList: vi.fn(async () => ({ records: [] })),
		draftPut: vi.fn(async () => ({ savedAtMs: 1_700_000_000_000 })),
		draftDiscard: vi.fn(async () => ({ discarded: true })),
		purgeApp: vi.fn(async () => ({ removed: 2 })),
		purgeAccount: vi.fn(async () => ({ removed: 5 })),
	};
}

function makeAndroidPlugin(): CapacitorNaiaExtBridgePlugin {
	return {
		openFile: vi.fn(async () => ({
			ok: true as const,
			fileName: "report.docx",
			bytesBase64: "UEsDBAo=",
			source: "local-file" as const,
			sourcePath: null,
		})),
		prepareTwoPhaseSave: vi.fn(async () => ({
			ok: true as const,
			sessionId: "android-session-01",
		})),
		commitTwoPhaseSave: vi.fn(async () => ({
			ok: true as const,
			confirmed: true,
			savedPath: "content://com.android.externalstorage.documents/doc/1",
			docRevision: 3,
		})),
		abortTwoPhaseSave: vi.fn(async () => ({ ok: true })),
		shareFile: vi.fn(async () => ({
			ok: true as const,
			shared: false,
			launched: true,
			completionStatus: "launched" as const,
		})),
		...makeCompleteDraftMethods(),
	};
}

function makeIosPlugin(): CapacitorNaiaExtBridgePlugin {
	return {
		openFile: vi.fn(async () => ({
			ok: true as const,
			fileName: "proposal.hwpx",
			bytesBase64: "UEsDBAo=",
			source: "local-file" as const,
			sourcePath: null,
		})),
		stageAtomicExport: vi.fn(async () => ({
			ok: true as const,
			stageId: "ios-stage-01",
		})),
		presentAtomicExport: vi.fn(async () => ({
			ok: true as const,
			confirmed: true,
			savedPath: "file:///private/var/mobile/Documents/proposal.hwpx",
			docRevision: 4,
		})),
		cleanupAtomicExport: vi.fn(async () => ({
			ok: false as const,
			errorCode: "ALREADY_PRESENTING" as const,
			error: "Picker already presenting; user must cancel in OS picker",
		})),
		shareFile: vi.fn(async () => ({
			ok: true as const,
			shared: true,
			completionStatus: "completed" as const,
		})),
		...makeCompleteDraftMethods(),
	};
}

function makeWindow(
	plugin?: CapacitorNaiaExtBridgePlugin,
): CapacitorWindowLike {
	return {
		Capacitor: {
			isNativePlatform: () => true,
			getPlatform: () => "android",
			Plugins: plugin ? { NaiaExtBridge: plugin } : {},
		},
	};
}

describe("detectCapacitorExtBridgeSaveCommitMode", () => {
	it("detects two_phase for Android-style plugin (no stageAtomicExport)", () => {
		expect(detectCapacitorExtBridgeSaveCommitMode(makeAndroidPlugin())).toBe(
			"two_phase",
		);
	});

	it("detects atomic_export for iOS-style plugin (no prepareTwoPhaseSave)", () => {
		expect(detectCapacitorExtBridgeSaveCommitMode(makeIosPlugin())).toBe(
			"atomic_export",
		);
	});

	it("returns unsupported for missing or partial save method sets", () => {
		expect(detectCapacitorExtBridgeSaveCommitMode(undefined)).toBe(
			"unsupported",
		);
		expect(detectCapacitorExtBridgeSaveCommitMode(null)).toBe("unsupported");
		expect(
			detectCapacitorExtBridgeSaveCommitMode({
				prepareTwoPhaseSave: vi.fn(),
				commitTwoPhaseSave: vi.fn(),
				// missing abortTwoPhaseSave
			}),
		).toBe("unsupported");
		expect(
			detectCapacitorExtBridgeSaveCommitMode({
				stageAtomicExport: vi.fn(),
				presentAtomicExport: vi.fn(),
				// missing cleanupAtomicExport
			}),
		).toBe("unsupported");
	});
});

describe("hasCompleteNativeExtBridgeDraftStore", () => {
	it("returns true only when all 7 cohesive draft methods exist", () => {
		const complete = makeCompleteDraftMethods();
		expect(hasCompleteNativeExtBridgeDraftStore(complete)).toBe(true);

		const keys = [
			"draftProbe",
			"draftGet",
			"draftList",
			"draftPut",
			"draftDiscard",
			"purgeApp",
			"purgeAccount",
		] as const;

		for (const omitted of keys) {
			const partial: CapacitorNaiaExtBridgePlugin = { ...complete };
			delete partial[omitted];
			expect(hasCompleteNativeExtBridgeDraftStore(partial)).toBe(false);
		}
		expect(hasCompleteNativeExtBridgeDraftStore(undefined)).toBe(false);
	});
});

describe("createCapacitorExtBridgeClient", () => {
	it("delegates Android two_phase saveCopy and honest launched-only shareFile", async () => {
		const androidPlugin = makeAndroidPlugin();
		const client = createCapacitorExtBridgeClient(makeWindow(androidPlugin));

		expect(client.isAvailable()).toBe(true);
		expect(client.getSaveCommitMode()).toBe("two_phase");
		expect(client.hasCompleteDraftStore()).toBe(true);

		const prep = await client.prepareTwoPhaseSave({
			fileName: "report.docx",
			mimeType:
				"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			bytesBase64: "UEsDBAo=",
			docRevision: 3,
		});
		expect(prep).toEqual({ ok: true, sessionId: "android-session-01" });

		const commit = await client.commitTwoPhaseSave({
			sessionId: "android-session-01",
		});
		expect(commit).toEqual({
			ok: true,
			confirmed: true,
			savedPath: "content://com.android.externalstorage.documents/doc/1",
			docRevision: 3,
		});

		const shareRes = await client.shareFile({
			fileName: "report.docx",
			mimeType:
				"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			bytesBase64: "UEsDBAo=",
			title: "Share report",
		});
		expect(shareRes).toEqual({
			ok: true,
			shared: false,
			launched: true,
			completionStatus: "launched",
		});

		expect(
			await client.purgeApp({
				accountScopeHash: "local-anon",
				appId: "naia-word",
			}),
		).toBe(2);
		expect(
			await client.purgeAccount({ accountScopeHash: "local-anon" }),
		).toBe(5);
	});

	it("delegates iOS atomic_export, propagates ALREADY_PRESENTING, and returns completed shareFile", async () => {
		const iosPlugin = makeIosPlugin();
		const client = createCapacitorExtBridgeClient(makeWindow(iosPlugin));

		expect(client.getSaveCommitMode()).toBe("atomic_export");

		const staged = await client.stageAtomicExport({
			fileName: "proposal.hwpx",
			mimeType: "application/hwp+zip",
			bytesBase64: "UEsDBAo=",
			docRevision: 4,
		});
		expect(staged).toEqual({ ok: true, stageId: "ios-stage-01" });

		const cleanup = await client.cleanupAtomicExport({
			stageId: "ios-stage-01",
		});
		expect(cleanup).toEqual({
			ok: false,
			errorCode: "ALREADY_PRESENTING",
			error: "Picker already presenting; user must cancel in OS picker",
		});

		const shareRes = await client.shareFile({
			fileName: "proposal.hwpx",
			mimeType: "application/hwp+zip",
			bytesBase64: "UEsDBAo=",
		});
		expect(shareRes).toEqual({
			ok: true,
			shared: true,
			completionStatus: "completed",
		});
	});

	it("fails closed with UNSUPPORTED_HOST when plugin is absent", async () => {
		const client = createCapacitorExtBridgeClient(makeWindow(undefined));

		expect(client.isAvailable()).toBe(false);
		expect(client.getSaveCommitMode()).toBe("unsupported");
		expect(client.hasCompleteDraftStore()).toBe(false);

		expect(await client.openFile()).toMatchObject({
			ok: false,
			errorCode: "UNSUPPORTED_HOST",
		});
		expect(
			await client.shareFile({
				fileName: "a.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: "UEsDBAo=",
			}),
		).toMatchObject({
			ok: false,
			errorCode: "UNSUPPORTED_HOST",
		});
		await expect(
			client.draftProbe({
				accountScopeHash: "local-anon",
				appId: "naia-word",
			}),
		).rejects.toThrow("UNSUPPORTED_HOST");
	});
});

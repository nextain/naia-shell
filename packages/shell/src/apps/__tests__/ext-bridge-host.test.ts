// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebHttpAppStoreAdapter } from "../../lib/app-store-adapter";
import { saveConfig } from "../../lib/config";
import {
	type CapacitorNaiaExtBridgePlugin,
	EXT_BRIDGE_CHANNEL,
	type ExtBridgePlatformAdapter,
	type ExtBridgeSaveCopyCommitResult,
	type ExtBridgeTwoPhasePrepareResult,
	type TauriInvokeFn,
	type TempRecoveryMetadata,
	base64ToUint8Array,
	computeAccountScopeHash,
	createDefaultExtBridgePlatformAdapter,
	createInMemoryExtBridgeDraftStore,
	createTauriPlatformAdapter,
	createWebIndexedDbDraftStore,
	purgeExtBridgeDraftsForApp,
	setExtBridgeDraftStoreForTests,
	sha256HexUtf8,
	uint8ArrayToBase64,
} from "../../lib/ext-bridge-adapter";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import {
	WEB_REMOTE_KEY_STORAGE_KEY,
	WEB_REMOTE_USER_ID_STORAGE_KEY,
} from "../../lib/web-runtime/web-auth";
import { installExtBridgeHost } from "../generic-installed/ext-bridge-host";

const APP_ID = "land.naia.word";
const FRAME_ORIGIN = "https://apps-sandbox.naia.land";
const FRAME_SRC = `${FRAME_ORIGIN}/land.naia.word/0.3.13/index.html`;
const BASE_SHA = "a".repeat(64);
const SNAP_SHA = "b".repeat(64);

function makeZipBytes(extra = "hello"): Uint8Array {
	const text = new TextEncoder().encode(extra);
	const out = new Uint8Array(4 + text.byteLength);
	out.set([0x50, 0x4b, 0x03, 0x04], 0);
	out.set(text, 4);
	return out;
}

function makeDraftRecord(
	docKey: string,
	overrides: Partial<TempRecoveryMetadata> = {},
): TempRecoveryMetadata {
	return {
		docKey,
		fileName: "report.docx",
		format: "docx",
		source: "host-file",
		sourcePath: "docs/report.docx",
		baseSha256: BASE_SHA,
		snapshotSha256: SNAP_SHA,
		docRevision: 1,
		savedAtMs: Date.now(),
		activePage: 1,
		byteLength: 16,
		...overrides,
	};
}

interface MockFrameHarness {
	frame: HTMLIFrameElement;
	contentWindow: { postMessage: ReturnType<typeof vi.fn> };
	posted: Array<{ data: Record<string, unknown>; targetOrigin: string }>;
	dispatchFromFrame: (data: unknown, originOverride?: string) => void;
	waitForMessage: (
		predicate: (msg: Record<string, unknown>) => boolean,
		timeoutMs?: number,
	) => Promise<Record<string, unknown>>;
}

function createMockFrame(opts?: { sandbox?: string }): MockFrameHarness {
	const posted: Array<{ data: Record<string, unknown>; targetOrigin: string }> =
		[];
	const waiters: Array<{
		predicate: (msg: Record<string, unknown>) => boolean;
		resolve: (msg: Record<string, unknown>) => void;
	}> = [];

	const postMessage = vi.fn(
		(data: Record<string, unknown>, targetOrigin: string) => {
			posted.push({ data, targetOrigin });
			for (let i = waiters.length - 1; i >= 0; i--) {
				if (waiters[i].predicate(data)) {
					const w = waiters.splice(i, 1)[0];
					w.resolve(data);
				}
			}
		},
	);

	const contentWindow = { postMessage };
	const frame = document.createElement("iframe");
	if (opts?.sandbox) {
		frame.setAttribute("sandbox", opts.sandbox);
	}
	Object.defineProperty(frame, "contentWindow", {
		value: contentWindow,
		configurable: true,
	});

	const defaultOrigin =
		opts?.sandbox && !/\ballow-same-origin\b/i.test(opts.sandbox)
			? "null"
			: FRAME_ORIGIN;

	const dispatchFromFrame = (data: unknown, originOverride?: string) => {
		window.dispatchEvent(
			new MessageEvent("message", {
				data,
				origin: originOverride ?? defaultOrigin,
				source: contentWindow as unknown as MessageEventSource,
			}),
		);
	};

	const waitForMessage = (
		predicate: (msg: Record<string, unknown>) => boolean,
		timeoutMs = 2_000,
	): Promise<Record<string, unknown>> => {
		const existing = posted.find((entry) => predicate(entry.data));
		if (existing) return Promise.resolve(existing.data);
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(
					new Error(
						`Timed out waiting for bridge message (received ${posted.length})`,
					),
				);
			}, timeoutMs);
			waiters.push({
				predicate,
				resolve: (msg) => {
					clearTimeout(timer);
					resolve(msg);
				},
			});
		});
	};

	return { frame, contentWindow, posted, dispatchFromFrame, waitForMessage };
}

function flushMicrotasks(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 10));
}

function createUnsupportedAdapter(
	draftStore = createInMemoryExtBridgeDraftStore(),
): ExtBridgePlatformAdapter {
	return {
		saveCommitMode: "unsupported",
		draftStore,
		openFile: vi.fn(async () => ({
			ok: false as const,
			errorCode: "UNSUPPORTED_HOST" as const,
			error: "Unsupported",
		})),
		shareFile: vi.fn(async () => ({
			ok: false as const,
			errorCode: "UNSUPPORTED_HOST" as const,
			error: "Unsupported",
		})),
		purgeApp: (scope, appId) => draftStore.purgeApp(scope, appId),
		purgeAccount: (scope) => draftStore.purgeAccount(scope),
	};
}

describe("naia-ext-bridge:v1 (v1.2) host security & contract suite", () => {
	const disposers: Array<() => void> = [];
	const originalCapacitorDescriptor = Object.getOwnPropertyDescriptor(
		window,
		"Capacitor",
	);
	const originalIndexedDbDescriptor = Object.getOwnPropertyDescriptor(
		globalThis,
		"indexedDB",
	);
	const originalIdbKeyRangeDescriptor = Object.getOwnPropertyDescriptor(
		globalThis,
		"IDBKeyRange",
	);
	const originalTauriInternalsDescriptor = Object.getOwnPropertyDescriptor(
		window,
		"__TAURI_INTERNALS__",
	);

	beforeEach(() => {
		localStorage.clear();
		setExtBridgeDraftStoreForTests(null);
	});

	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.();
		}
		vi.useRealTimers();
		setExtBridgeDraftStoreForTests(null);
		localStorage.clear();
		if (originalCapacitorDescriptor) {
			Object.defineProperty(window, "Capacitor", originalCapacitorDescriptor);
		} else {
			delete (window as unknown as Record<string, unknown>).Capacitor;
		}
		if (originalIndexedDbDescriptor) {
			Object.defineProperty(
				globalThis,
				"indexedDB",
				originalIndexedDbDescriptor,
			);
		} else {
			delete (globalThis as unknown as Record<string, unknown>).indexedDB;
		}
		if (originalIdbKeyRangeDescriptor) {
			Object.defineProperty(
				globalThis,
				"IDBKeyRange",
				originalIdbKeyRangeDescriptor,
			);
		} else {
			delete (globalThis as unknown as Record<string, unknown>).IDBKeyRange;
		}
		if (originalTauriInternalsDescriptor) {
			Object.defineProperty(
				window,
				"__TAURI_INTERNALS__",
				originalTauriInternalsDescriptor,
			);
		} else {
			delete (window as unknown as Record<string, unknown>)
				.__TAURI_INTERNALS__;
		}
		setWebAssetsModeForTests(null);
	});

	// -------------------------------------------------------------------------
	// Case 1: Untrusted event.source / wrong event.origin silently ignored
	// -------------------------------------------------------------------------
	it("1. silently ignores untrusted event.source and wrong event.origin with 0 replies and 0 mutations", async () => {
		const store = createInMemoryExtBridgeDraftStore();
		const adapter = createUnsupportedAdapter(store);
		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(
				harness.frame,
				FRAME_SRC,
				APP_ID,
				["files.pick", "downloads", "storage"],
				{ adapter, accountId: "user-1", getAccountId: () => "user-1" },
			),
		);

		const docKey = `new:11111111-2222-3333-4444-555555555555`;
		const putMsg = {
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-untrusted-1",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(docKey),
				bytes: makeZipBytes(),
				docRevision: 1,
			},
		};

		// Untrusted source (another window)
		window.dispatchEvent(
			new MessageEvent("message", {
				data: putMsg,
				origin: FRAME_ORIGIN,
				source: window,
			}),
		);
		// Wrong origin from right source
		harness.dispatchFromFrame(putMsg, "https://evil.example.com");
		// Wrong channel
		harness.dispatchFromFrame({ ...putMsg, channel: "wrong-channel" });

		await flushMicrotasks();

		expect(harness.posted).toHaveLength(0);
		expect(adapter.openFile).not.toHaveBeenCalled();
		const scope = await computeAccountScopeHash("user-1");
		const list = await store.list(scope, APP_ID);
		expect(list.records).toHaveLength(0);
	});

	// -------------------------------------------------------------------------
	// Case 2: Unapproved appId / missing permission -> PERMISSION_DENIED
	// -------------------------------------------------------------------------
	it("2. rejects missing permissions with PERMISSION_DENIED and 0 dialogs/writes", async () => {
		const store = createInMemoryExtBridgeDraftStore();
		const openFileSpy = vi.fn(async () => ({
			ok: true as const,
			fileName: "a.docx",
			bytes: makeZipBytes(),
		}));
		const prepareSpy = vi.fn();
		const adapter: ExtBridgePlatformAdapter = {
			...createUnsupportedAdapter(store),
			saveCommitMode: "two_phase",
			openFile: openFileSpy,
			prepareTwoPhaseSave: prepareSpy,
		};

		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(harness.frame, FRAME_SRC, "land.naia.unapproved", [], {
				adapter,
				accountId: "user-1",
				getAccountId: () => "user-1",
			}),
		);

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "perm-open",
			action: "openFile",
			payload: {},
		});
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "perm-save",
			action: "saveCopy",
			payload: {
				fileName: "out.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				supportsCommitHandshake: true,
			},
		});
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "perm-draft",
			action: "draftSync",
			payload: { op: "probe" },
		});

		const r1 = await harness.waitForMessage((m) => m.requestId === "perm-open");
		const r2 = await harness.waitForMessage((m) => m.requestId === "perm-save");
		const r3 = await harness.waitForMessage((m) => m.requestId === "perm-draft");

		expect(r1).toMatchObject({ ok: false, action: "openFile", errorCode: "PERMISSION_DENIED" });
		expect(r2).toMatchObject({ ok: false, action: "saveCopy", errorCode: "PERMISSION_DENIED" });
		expect(r3).toMatchObject({ ok: false, action: "draftSync", errorCode: "PERMISSION_DENIED" });
		expect(openFileSpy).not.toHaveBeenCalled();
		expect(prepareSpy).not.toHaveBeenCalled();
	});

	// -------------------------------------------------------------------------
	// Case 3: Traversal sourcePath rejected in draftSync.put & coerced in openFile
	// -------------------------------------------------------------------------
	it("3. rejects traversal/control/oversized sourcePath in draftSync.put with INVALID_KEY and coerces invalid openFile sourcePath to null", async () => {
		const store = createInMemoryExtBridgeDraftStore();
		const adapter: ExtBridgePlatformAdapter = {
			...createUnsupportedAdapter(store),
			openFile: vi.fn(async () => ({
				ok: true as const,
				fileName: "secret.docx",
				bytes: makeZipBytes(),
				source: "host-file" as const,
				sourcePath: "../secret.docx",
			})),
		};

		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(
				harness.frame,
				FRAME_SRC,
				APP_ID,
				["files.pick", "downloads", "storage"],
				{ adapter, accountId: "user-1", getAccountId: () => "user-1" },
			),
		);

		const badPaths = [
			"../secret.docx",
			"/etc/passwd",
			"docs\\a.docx",
			"docs/a\u0000.docx",
			"a".repeat(513),
		];
		const docKey = "new:11111111-2222-3333-4444-555555555555";

		for (let i = 0; i < badPaths.length; i++) {
			const reqId = `bad-path-${i}`;
			harness.dispatchFromFrame({
				channel: EXT_BRIDGE_CHANNEL,
				requestId: reqId,
				action: "draftSync",
				payload: {
					op: "put",
					record: makeDraftRecord(docKey, { sourcePath: badPaths[i] }),
					bytes: makeZipBytes(),
					docRevision: 1,
				},
			});
			const reply = await harness.waitForMessage((m) => m.requestId === reqId);
			expect(reply).toMatchObject({
				ok: false,
				action: "draftSync",
				errorCode: "INVALID_KEY",
			});
		}

		// Verify 0 bytes written
		const scope = await computeAccountScopeHash("user-1");
		expect((await store.list(scope, APP_ID)).records).toHaveLength(0);

		// openFile with invalid sourcePath from adapter must coerce to null
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "open-coerce",
			action: "openFile",
			payload: { accept: [".docx"] },
		});
		const openReply = await harness.waitForMessage(
			(m) => m.requestId === "open-coerce",
		);
		expect(openReply).toMatchObject({
			ok: true,
			action: "openFile",
			fileName: "secret.docx",
			sourcePath: null,
		});
	});

	// -------------------------------------------------------------------------
	// Case 4: NFC vs NFD distinct keys (zero normalization, zero collision)
	// -------------------------------------------------------------------------
	it("4. preserves distinct NFC vs NFD raw UTF-8 keys with zero collision on put and list(keyPrefix)", async () => {
		const store = createInMemoryExtBridgeDraftStore();
		const adapter = createUnsupportedAdapter(store);
		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(
				harness.frame,
				FRAME_SRC,
				APP_ID,
				["files.pick", "downloads", "storage"],
				{ adapter, accountId: "user-1", getAccountId: () => "user-1" },
			),
		);

		const nfcPath = "보고서.docx".normalize("NFC");
		const nfdPath = "보고서.docx".normalize("NFD");
		expect(nfcPath).not.toBe(nfdPath);

		const nfcHash = await sha256HexUtf8(nfcPath);
		const nfdHash = await sha256HexUtf8(nfdPath);
		expect(nfcHash).not.toBe(nfdHash);

		const nfcKey = `host:${nfcHash}:${BASE_SHA}`;
		const nfdKey = `host:${nfdHash}:${BASE_SHA}`;

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "put-nfc",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(nfcKey, { sourcePath: nfcPath, docRevision: 1 }),
				bytes: makeZipBytes("nfc-content"),
				docRevision: 1,
			},
		});
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "put-nfd",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(nfdKey, { sourcePath: nfdPath, docRevision: 2 }),
				bytes: makeZipBytes("nfd-content"),
				docRevision: 2,
			},
		});

		expect(await harness.waitForMessage((m) => m.requestId === "put-nfc")).toMatchObject({ ok: true });
		expect(await harness.waitForMessage((m) => m.requestId === "put-nfd")).toMatchObject({ ok: true });

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "list-nfc",
			action: "draftSync",
			payload: { op: "list", keyPrefix: `host:${nfcHash}:` },
		});
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "list-nfd",
			action: "draftSync",
			payload: { op: "list", keyPrefix: `host:${nfdHash}:` },
		});

		const listNfc = await harness.waitForMessage((m) => m.requestId === "list-nfc");
		const listNfd = await harness.waitForMessage((m) => m.requestId === "list-nfd");

		expect(listNfc.ok).toBe(true);
		expect((listNfc.records as TempRecoveryMetadata[]).map((r) => r.docKey)).toEqual([nfcKey]);
		expect((listNfc.records as TempRecoveryMetadata[])[0].sourcePath).toBe(nfcPath);

		expect(listNfd.ok).toBe(true);
		expect((listNfd.records as TempRecoveryMetadata[]).map((r) => r.docKey)).toEqual([nfdKey]);
		expect((listNfd.records as TempRecoveryMetadata[])[0].sourcePath).toBe(nfdPath);
	});

	// -------------------------------------------------------------------------
	// Case 5: docRevision invalid types rejected with INVALID_REVISION + echo
	// -------------------------------------------------------------------------
	it("5. rejects invalid docRevision types on saveCopy and draftSync.put with INVALID_REVISION and echoes valid docRevision", async () => {
		const store = createInMemoryExtBridgeDraftStore();
		const adapter: ExtBridgePlatformAdapter = {
			...createUnsupportedAdapter(store),
			saveCommitMode: "two_phase",
			prepareTwoPhaseSave: vi.fn(async (req) => ({
				ok: true as const,
				commitWrite: async () => ({
					ok: true as const,
					confirmed: true,
					savedPath: `/tmp/${req.fileName}`,
					docRevision: req.docRevision,
				}),
				abort: async () => {},
			})),
		};

		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(
				harness.frame,
				FRAME_SRC,
				APP_ID,
				["files.pick", "downloads", "storage"],
				{ adapter, accountId: "user-1", getAccountId: () => "user-1" },
			),
		);

		const invalidRevisions: unknown[] = [null, "1", 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY];
		const docKey = "new:22222222-2222-3333-4444-555555555555";

		for (let i = 0; i < invalidRevisions.length; i++) {
			const rev = invalidRevisions[i];
			const saveId = `bad-save-rev-${i}`;
			harness.dispatchFromFrame({
				channel: EXT_BRIDGE_CHANNEL,
				requestId: saveId,
				action: "saveCopy",
				payload: {
					fileName: "out.docx",
					mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
					bytes: makeZipBytes(),
					docRevision: rev,
					supportsCommitHandshake: true,
				},
			});
			const saveReply = await harness.waitForMessage((m) => m.requestId === saveId);
			expect(saveReply).toMatchObject({ ok: false, action: "saveCopy", errorCode: "INVALID_REVISION" });

			const putId = `bad-put-rev-${i}`;
			harness.dispatchFromFrame({
				channel: EXT_BRIDGE_CHANNEL,
				requestId: putId,
				action: "draftSync",
				payload: {
					op: "put",
					record: { ...makeDraftRecord(docKey), docRevision: rev },
					bytes: makeZipBytes(),
					docRevision: rev,
				},
			});
			const putReply = await harness.waitForMessage((m) => m.requestId === putId);
			expect(putReply).toMatchObject({ ok: false, action: "draftSync", errorCode: "INVALID_REVISION" });
		}

		// Valid docRevision echoed on saveCopy
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "good-save-rev",
			action: "saveCopy",
			payload: {
				fileName: "out.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				docRevision: 42,
				supportsCommitHandshake: true,
			},
		});
		await harness.waitForMessage(
			(m) => m.requestId === "good-save-rev" && m.event === "readyToCommit",
		);
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "commit-good-rev",
			action: "commitSave",
			payload: { targetRequestId: "good-save-rev" },
		});
		const finalReply = await harness.waitForMessage(
			(m) => m.requestId === "good-save-rev" && m.ok === true,
		);
		expect(finalReply).toMatchObject({
			ok: true,
			action: "saveCopy",
			confirmed: true,
			docRevision: 42,
		});
	});

	// -------------------------------------------------------------------------
	// Case 6: saveCopy confirmed: false vs true & legacy 0.3.13 safety gate
	// -------------------------------------------------------------------------
	it("6. enforces legacy 0.3.13 UNSUPPORTED_HOST safety gate and preserves confirmed: false vs confirmed: true semantics", async () => {
		const prepareSpy = vi.fn(async (req) => ({
			ok: true as const,
			commitWrite: async () => ({
				ok: true as const,
				confirmed: req.fileName === "confirmed.docx",
				savedPath: `/tmp/${req.fileName}`,
				docRevision: req.docRevision,
			}),
			abort: async () => {},
		}));
		const adapter: ExtBridgePlatformAdapter = {
			...createUnsupportedAdapter(),
			saveCommitMode: "two_phase",
			prepareTwoPhaseSave: prepareSpy,
		};

		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(harness.frame, FRAME_SRC, APP_ID, ["downloads"], {
				adapter,
				accountId: "user-1",
				getAccountId: () => "user-1",
			}),
		);

		// Legacy 0.3.13 guest without supportsCommitHandshake / protocolVersion "1.2"
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "legacy-0313",
			action: "saveCopy",
			payload: {
				fileName: "legacy.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				docRevision: 1,
			},
		});
		const legacyReply = await harness.waitForMessage(
			(m) => m.requestId === "legacy-0313",
		);
		expect(legacyReply).toMatchObject({
			ok: false,
			action: "saveCopy",
			errorCode: "UNSUPPORTED_HOST",
		});
		expect(prepareSpy).not.toHaveBeenCalled();

		// v1.2 guest with confirmed: false
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "save-unconfirmed",
			action: "saveCopy",
			payload: {
				fileName: "unconfirmed.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				docRevision: 2,
				protocolVersion: "1.2",
			},
		});
		await harness.waitForMessage(
			(m) => m.requestId === "save-unconfirmed" && m.event === "readyToCommit",
		);
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "commit-unconfirmed",
			action: "commitSave",
			payload: { targetRequestId: "save-unconfirmed" },
		});
		const unconfirmedReply = await harness.waitForMessage(
			(m) => m.requestId === "save-unconfirmed" && m.ok === true,
		);
		expect(unconfirmedReply).toMatchObject({
			ok: true,
			confirmed: false,
			docRevision: 2,
		});

		// v1.2 guest with confirmed: true
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "save-confirmed",
			action: "saveCopy",
			payload: {
				fileName: "confirmed.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				docRevision: 3,
				supportsCommitHandshake: true,
			},
		});
		await harness.waitForMessage(
			(m) => m.requestId === "save-confirmed" && m.event === "readyToCommit",
		);
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "commit-confirmed",
			action: "commitSave",
			payload: { targetRequestId: "save-confirmed" },
		});
		const confirmedReply = await harness.waitForMessage(
			(m) => m.requestId === "save-confirmed" && m.ok === true,
		);
		expect(confirmedReply).toMatchObject({
			ok: true,
			confirmed: true,
			docRevision: 3,
		});
	});

	// -------------------------------------------------------------------------
	// Case 7: draftSync.put QUOTA_EXCEEDED + genuine LRU maxSnapshots + TTL expiry
	// -------------------------------------------------------------------------
	it("7. returns QUOTA_EXCEEDED on per-app quota overflow and enforces genuine LRU maxSnapshots eviction (get updates recency without mutating savedAtMs) & TTL expiry pruning", async () => {
		let nowMs = 1_000;
		const store = createInMemoryExtBridgeDraftStore({
			quotaBytes: 60,
			maxSnapshots: 2,
			ttlDays: 7,
			now: () => nowMs,
		});
		const adapter = createUnsupportedAdapter(store);
		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(harness.frame, FRAME_SRC, APP_ID, ["storage"], {
				adapter,
				accountId: "user-1",
				getAccountId: () => "user-1",
				now: () => nowMs,
			}),
		);

		const k1 = "new:00000001-0000-0000-0000-000000000001";
		const k2 = "new:00000002-0000-0000-0000-000000000002";
		const k3 = "new:00000003-0000-0000-0000-000000000003";

		// t=1000: Put k1 (20 bytes)
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-put-1",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(k1, { savedAtMs: 1_000 }),
				bytes: new Uint8Array(20).fill(1),
				docRevision: 1,
			},
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "q-put-1"),
		).toMatchObject({ ok: true });

		// Put overflow (50 bytes -> 20 + 50 = 70 > 60 => QUOTA_EXCEEDED)
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-put-overflow",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(k2, { savedAtMs: 1_500 }),
				bytes: new Uint8Array(50).fill(2),
				docRevision: 1,
			},
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "q-put-overflow"),
		).toMatchObject({
			ok: false,
			action: "draftSync",
			errorCode: "QUOTA_EXCEEDED",
		});

		// t=2000: Put k2 (20 bytes)
		nowMs = 2_000;
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-put-2",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(k2, { savedAtMs: 2_000 }),
				bytes: new Uint8Array(20).fill(2),
				docRevision: 1,
			},
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "q-put-2"),
		).toMatchObject({ ok: true });

		// t=3000: get(k1) touches k1 recency without mutating k1.savedAtMs (still 1000)
		nowMs = 3_000;
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-get-k1-touch",
			action: "draftSync",
			payload: { op: "get", docKey: k1 },
		});
		const touchReply = await harness.waitForMessage(
			(m) => m.requestId === "q-get-k1-touch",
		);
		expect(touchReply).toMatchObject({ ok: true });
		expect((touchReply.record as TempRecoveryMetadata).savedAtMs).toBe(1_000);

		// t=4000: Put k3 (20 bytes) -> MUST evict k2 (least recently used), NOT k1 (oldest saved)!
		nowMs = 4_000;
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-put-3",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(k3, { savedAtMs: 4_000 }),
				bytes: new Uint8Array(20).fill(3),
				docRevision: 1,
			},
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "q-put-3"),
		).toMatchObject({ ok: true });

		// Verify k2 was evicted
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-get-k2-evicted",
			action: "draftSync",
			payload: { op: "get", docKey: k2 },
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "q-get-k2-evicted"),
		).toMatchObject({ ok: true, record: null });

		// Verify list() returns [k3, k1] ordered by savedAtMs DESC and k1 retains savedAtMs === 1000
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-list-lru",
			action: "draftSync",
			payload: { op: "list" },
		});
		const lruList = await harness.waitForMessage(
			(m) => m.requestId === "q-list-lru",
		);
		const lruRecords = lruList.records as TempRecoveryMetadata[];
		expect(lruRecords.map((r) => r.docKey)).toEqual([k3, k1]);
		expect(lruRecords[1].savedAtMs).toBe(1_000);

		// Advance clock past 7-day TTL -> list & get prune expired entries
		nowMs += 8 * 24 * 60 * 60 * 1000;
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-get-expired",
			action: "draftSync",
			payload: { op: "get", docKey: k3 },
		});
		const expiredGet = await harness.waitForMessage(
			(m) => m.requestId === "q-get-expired",
		);
		expect(expiredGet).toMatchObject({ ok: true, record: null });

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-list-expired",
			action: "draftSync",
			payload: { op: "list" },
		});
		const expiredList = await harness.waitForMessage(
			(m) => m.requestId === "q-list-expired",
		);
		expect(expiredList.records).toEqual([]);
	});

	// -------------------------------------------------------------------------
	// Case 8: Opaque sandbox (origin === "null") UNSUPPORTED_HOST + draftSync
	// -------------------------------------------------------------------------
	it("8. handles opaque sandbox (origin === 'null') with graceful UNSUPPORTED_HOST replies and working draftSync with targetOrigin '*'", async () => {
		const store = createInMemoryExtBridgeDraftStore();
		const adapter = createUnsupportedAdapter(store);
		const harness = createMockFrame({
			sandbox: "allow-scripts allow-forms allow-downloads allow-popups",
		});
		disposers.push(
			installExtBridgeHost(
				harness.frame,
				FRAME_SRC,
				APP_ID,
				["files.pick", "downloads"],
				{ adapter, accountId: "user-1", getAccountId: () => "user-1" },
			),
		);

		harness.dispatchFromFrame(
			{ channel: EXT_BRIDGE_CHANNEL, requestId: "op-open", action: "openFile", payload: {} },
			"null",
		);
		harness.dispatchFromFrame(
			{
				channel: EXT_BRIDGE_CHANNEL,
				requestId: "op-save",
				action: "saveCopy",
				payload: {
					fileName: "a.docx",
					mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
					bytes: makeZipBytes(),
				},
			},
			"null",
		);
		harness.dispatchFromFrame(
			{
				channel: EXT_BRIDGE_CHANNEL,
				requestId: "op-share",
				action: "shareFile",
				payload: {
					fileName: "a.docx",
					mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
					bytes: makeZipBytes(),
				},
			},
			"null",
		);
		harness.dispatchFromFrame(
			{
				channel: EXT_BRIDGE_CHANNEL,
				requestId: "op-probe",
				action: "draftSync",
				payload: { op: "probe" },
			},
			"null",
		);

		expect(await harness.waitForMessage((m) => m.requestId === "op-open")).toMatchObject({
			ok: false,
			errorCode: "UNSUPPORTED_HOST",
		});
		expect(await harness.waitForMessage((m) => m.requestId === "op-save")).toMatchObject({
			ok: false,
			errorCode: "UNSUPPORTED_HOST",
		});
		expect(await harness.waitForMessage((m) => m.requestId === "op-share")).toMatchObject({
			ok: false,
			errorCode: "UNSUPPORTED_HOST",
		});
		expect(await harness.waitForMessage((m) => m.requestId === "op-probe")).toMatchObject({
			ok: true,
			available: true,
		});

		// All opaque sandbox replies use "*" targetOrigin (only to frame.contentWindow)
		expect(harness.posted.every((p) => p.targetOrigin === "*")).toBe(true);
	});

	// -------------------------------------------------------------------------
	// Case 9: Desktop two_phase saveCopy (>12s dialog + cancel tombstone & commitSave gate)
	// -------------------------------------------------------------------------
	it("9. Desktop two_phase saveCopy: >12s dialog completes cleanly with commitSave; cancel tombstone aborts with nativeWriteCount === 0", async () => {
		let nativeWriteCount = 0;
		let abortCount = 0;
		let resolvePrepare!: (res: {
			ok: true;
			commitWrite: () => Promise<{ ok: true; confirmed: true; savedPath: string; docRevision?: number }>;
			abort: () => Promise<void>;
		}) => void;

		const adapter: ExtBridgePlatformAdapter = {
			...createUnsupportedAdapter(),
			saveCommitMode: "two_phase",
			prepareTwoPhaseSave: vi.fn(
				(req) =>
					new Promise<ExtBridgeTwoPhasePrepareResult>((resolve) => {
						resolvePrepare = resolve;
						void req;
					}),
			),
		};

		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(harness.frame, FRAME_SRC, APP_ID, ["downloads"], {
				adapter,
				accountId: "user-1",
				getAccountId: () => "user-1",
			}),
		);
		// Let mount-time WebCrypto SHA-256 settle before engaging fake timers.
		await flushMicrotasks();
		vi.useFakeTimers();

		// (a) >12s dialog completes cleanly with commitSave
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tp-long",
			action: "saveCopy",
			payload: {
				fileName: "long.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				docRevision: 7,
				supportsCommitHandshake: true,
			},
		});

		await vi.advanceTimersByTimeAsync(15_000); // > 12s while user is inside OS dialog
		expect(
			harness.posted.some(
				(p) => p.data.requestId === "tp-long" && p.data.event === "dialogOpened",
			),
		).toBe(true);

		resolvePrepare({
			ok: true,
			commitWrite: async () => {
				nativeWriteCount += 1;
				return { ok: true, confirmed: true, savedPath: "/docs/long.docx", docRevision: 7 };
			},
			abort: async () => {
				abortCount += 1;
			},
		});
		await vi.advanceTimersByTimeAsync(0);

		expect(
			harness.posted.some(
				(p) => p.data.requestId === "tp-long" && p.data.event === "readyToCommit",
			),
		).toBe(true);

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tp-commit-1",
			action: "commitSave",
			payload: { targetRequestId: "tp-long" },
		});
		await vi.advanceTimersByTimeAsync(0);

		const longFinal = harness.posted.find(
			(p) => p.data.requestId === "tp-long" && p.data.ok === true,
		);
		expect(longFinal?.data).toMatchObject({
			ok: true,
			confirmed: true,
			savedPath: "/docs/long.docx",
			docRevision: 7,
		});
		expect(nativeWriteCount).toBe(1);

		// (b) Guest cancels (recorded in cancelledRequestIds) -> raced prepare fails commitSave gate -> 0 native writes
		nativeWriteCount = 0;
		abortCount = 0;
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tp-raced",
			action: "saveCopy",
			payload: {
				fileName: "raced.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				docRevision: 8,
				supportsCommitHandshake: true,
			},
		});
		await vi.advanceTimersByTimeAsync(0);

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tp-cancel-raced",
			action: "cancel",
			payload: { targetRequestId: "tp-raced" },
		});
		await vi.advanceTimersByTimeAsync(0);

		resolvePrepare({
			ok: true,
			commitWrite: async () => {
				nativeWriteCount += 1;
				return { ok: true, confirmed: true, savedPath: "/docs/raced.docx", docRevision: 8 };
			},
			abort: async () => {
				abortCount += 1;
			},
		});
		await vi.advanceTimersByTimeAsync(0);

		const racedFinal = harness.posted.find(
			(p) => p.data.requestId === "tp-raced" && p.data.ok === false,
		);
		expect(racedFinal?.data).toMatchObject({
			ok: false,
			action: "saveCopy",
			errorCode: "CANCELLED",
		});
		expect(nativeWriteCount).toBe(0);
		expect(abortCount).toBe(1);
	});

	// -------------------------------------------------------------------------
	// Case 10: iOS/mobile atomic_export saveCopy (a, b, c, d)
	// -------------------------------------------------------------------------
	it("10. iOS/mobile atomic_export saveCopy: (a) cancel/TTL before commitPresent, (b) >12s picker wait, (c) ALREADY_PRESENTING, (d) unconfirmed/IO_ERROR temp cleanup", async () => {
		let pickerPresentedCount = 0;
		let tempFilesActive = 0;
		let resolvePresent!: (res: {
			ok: true;
			confirmed: boolean;
		} | {
			ok: false;
			errorCode: "IO_ERROR";
			error: string;
		}) => void;

		const adapter: ExtBridgePlatformAdapter = {
			...createUnsupportedAdapter(),
			saveCommitMode: "atomic_export",
			stageAtomicExport: vi.fn(async () => {
				tempFilesActive += 1;
				let cleaned = false;
				return {
					ok: true as const,
					present: () => {
						pickerPresentedCount += 1;
						return new Promise<ExtBridgeSaveCopyCommitResult>((resolve) => {
							resolvePresent = resolve;
						});
					},
					cleanup: async () => {
						if (!cleaned) {
							cleaned = true;
							tempFilesActive -= 1;
						}
					},
				};
			}),
		};

		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(harness.frame, FRAME_SRC, APP_ID, ["downloads"], {
				adapter,
				accountId: "user-1",
				getAccountId: () => "user-1",
				commitPresentTimeoutMs: 5_000,
			}),
		);
		await flushMicrotasks();
		vi.useFakeTimers();

		// (a1) Guest cancels after readyToPresent before commitPresent -> picker NEVER opens, temp deleted
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "ae-cancel-early",
			action: "saveCopy",
			payload: {
				fileName: "a.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				supportsCommitHandshake: true,
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(
			harness.posted.some(
				(p) =>
					p.data.requestId === "ae-cancel-early" &&
					p.data.event === "readyToPresent",
			),
		).toBe(true);
		expect(pickerPresentedCount).toBe(0);

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "ae-cancel-cmd",
			action: "cancel",
			payload: { targetRequestId: "ae-cancel-early" },
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(
			harness.posted.find(
				(p) => p.data.requestId === "ae-cancel-early" && p.data.ok === false,
			)?.data,
		).toMatchObject({ ok: false, errorCode: "CANCELLED" });
		expect(pickerPresentedCount).toBe(0);
		expect(tempFilesActive).toBe(0);

		// (a2) TTL expiry without commitPresent -> picker NEVER opens, temp deleted
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "ae-ttl-expire",
			action: "saveCopy",
			payload: {
				fileName: "ttl.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				supportsCommitHandshake: true,
			},
		});
		await vi.advanceTimersByTimeAsync(5_500);
		expect(
			harness.posted.find(
				(p) => p.data.requestId === "ae-ttl-expire" && p.data.ok === false,
			)?.data,
		).toMatchObject({ ok: false, errorCode: "CANCELLED" });
		expect(pickerPresentedCount).toBe(0);
		expect(tempFilesActive).toBe(0);

		// (b) + (c) On-time readyToPresent -> commitPresent -> >12s picker wait -> late cancel returns ALREADY_PRESENTING -> confirmed: true + temp deleted
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "ae-present-ok",
			action: "saveCopy",
			payload: {
				fileName: "ok.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				docRevision: 5,
				supportsCommitHandshake: true,
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "ae-commit-present",
			action: "commitPresent",
			payload: { targetRequestId: "ae-present-ok" },
		});
		await vi.advanceTimersByTimeAsync(15_000); // > 12s picker wait
		expect(pickerPresentedCount).toBe(1);

		// (c) Late cancel while presenting -> ALREADY_PRESENTING (NEVER fake CANCELLED!)
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "ae-late-cancel",
			action: "cancel",
			payload: { targetRequestId: "ae-present-ok" },
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(
			harness.posted.find((p) => p.data.requestId === "ae-late-cancel")?.data,
		).toMatchObject({
			ok: false,
			action: "cancel",
			errorCode: "ALREADY_PRESENTING",
		});

		resolvePresent({ ok: true, confirmed: true });
		await vi.advanceTimersByTimeAsync(0);
		expect(
			harness.posted.find(
				(p) => p.data.requestId === "ae-present-ok" && p.data.ok === true,
			)?.data,
		).toMatchObject({ ok: true, confirmed: true, docRevision: 5 });
		expect(tempFilesActive).toBe(0);

		// (d1) Post-commit unconfirmed { ok: true, confirmed: false } still cleans up temp file
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "ae-unconfirmed",
			action: "saveCopy",
			payload: {
				fileName: "u.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				supportsCommitHandshake: true,
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "ae-cp-u",
			action: "commitPresent",
			payload: { targetRequestId: "ae-unconfirmed" },
		});
		await vi.advanceTimersByTimeAsync(0);
		resolvePresent({ ok: true, confirmed: false });
		await vi.advanceTimersByTimeAsync(0);
		expect(
			harness.posted.find(
				(p) => p.data.requestId === "ae-unconfirmed" && p.data.ok === true,
			)?.data,
		).toMatchObject({ ok: true, confirmed: false });
		expect(tempFilesActive).toBe(0);

		// (d2) Post-launch IO_ERROR still cleans up temp file
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "ae-ioerr",
			action: "saveCopy",
			payload: {
				fileName: "e.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
				supportsCommitHandshake: true,
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "ae-cp-e",
			action: "commitPresent",
			payload: { targetRequestId: "ae-ioerr" },
		});
		await vi.advanceTimersByTimeAsync(0);
		resolvePresent({ ok: false, errorCode: "IO_ERROR", error: "Disk full" });
		await vi.advanceTimersByTimeAsync(0);
		expect(
			harness.posted.find(
				(p) => p.data.requestId === "ae-ioerr" && p.data.ok === false,
			)?.data,
		).toMatchObject({ ok: false, errorCode: "IO_ERROR" });
		expect(tempFilesActive).toBe(0);
	});

	// -------------------------------------------------------------------------
	// Case 11: Cross-account isolation & logout/switch cleanup
	// -------------------------------------------------------------------------
	it("11. enforces cross-account isolation and purges User A drafts on logout/switch so User B sees 0 records and stale User A frame gets PERMISSION_DENIED", async () => {
		const store = createInMemoryExtBridgeDraftStore();
		const adapter = createUnsupportedAdapter(store);
		let liveAccount: string | null = "user-A";

		const frameA = createMockFrame();
		disposers.push(
			installExtBridgeHost(frameA.frame, FRAME_SRC, APP_ID, ["storage"], {
				adapter,
				accountId: "user-A",
				getAccountId: () => liveAccount,
			}),
		);

		const docKey = "new:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
		frameA.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "a-put",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(docKey),
				bytes: makeZipBytes("secret-user-A"),
				docRevision: 1,
			},
		});
		expect(await frameA.waitForMessage((m) => m.requestId === "a-put")).toMatchObject({
			ok: true,
		});

		// Switch account to User B
		liveAccount = "user-B";

		// Stale User A frame request triggers purge & returns PERMISSION_DENIED
		frameA.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "a-stale-list",
			action: "draftSync",
			payload: { op: "list" },
		});
		const staleReply = await frameA.waitForMessage(
			(m) => m.requestId === "a-stale-list",
		);
		expect(staleReply).toMatchObject({
			ok: false,
			action: "draftSync",
			errorCode: "PERMISSION_DENIED",
		});

		// Verify User A's scope was purged from the underlying store
		const scopeA = await computeAccountScopeHash("user-A");
		expect((await store.list(scopeA, APP_ID)).records).toHaveLength(0);

		// User B mounts a fresh frame and sees 0 records
		const frameB = createMockFrame();
		disposers.push(
			installExtBridgeHost(frameB.frame, FRAME_SRC, APP_ID, ["storage"], {
				adapter,
				accountId: "user-B",
				getAccountId: () => liveAccount,
			}),
		);
		frameB.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "b-list",
			action: "draftSync",
			payload: { op: "list" },
		});
		const bList = await frameB.waitForMessage((m) => m.requestId === "b-list");
		expect(bList).toMatchObject({ ok: true, records: [] });

		frameB.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "b-get",
			action: "draftSync",
			payload: { op: "get", docKey },
		});
		const bGet = await frameB.waitForMessage((m) => m.requestId === "b-get");
		expect(bGet).toMatchObject({ ok: true, record: null });
	});

	// -------------------------------------------------------------------------
	// Case 12: Honest Android shareFile vs iOS shareFile semantics
	// -------------------------------------------------------------------------
	it("12. preserves honest Android shareFile (shared: false, launched: true, completionStatus: 'launched') vs iOS shareFile (completed / CANCELLED)", async () => {
		// Android adapter
		const androidAdapter: ExtBridgePlatformAdapter = {
			...createUnsupportedAdapter(),
			shareFile: vi.fn(async () => ({
				ok: true as const,
				shared: false,
				launched: true,
				completionStatus: "launched" as const,
			})),
		};
		const androidFrame = createMockFrame();
		disposers.push(
			installExtBridgeHost(androidFrame.frame, FRAME_SRC, APP_ID, ["downloads"], {
				adapter: androidAdapter,
				accountId: "user-1",
				getAccountId: () => "user-1",
			}),
		);
		androidFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "share-android",
			action: "shareFile",
			payload: {
				fileName: "doc.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
			},
		});
		const androidReply = await androidFrame.waitForMessage(
			(m) => m.requestId === "share-android",
		);
		expect(androidReply).toMatchObject({
			ok: true,
			action: "shareFile",
			shared: false,
			launched: true,
			completionStatus: "launched",
		});

		// iOS adapter (completed & cancelled)
		let iosComplete = true;
		const iosAdapter: ExtBridgePlatformAdapter = {
			...createUnsupportedAdapter(),
			shareFile: vi.fn(async () =>
				iosComplete
					? {
							ok: true as const,
							shared: true,
							completionStatus: "completed" as const,
						}
					: {
							ok: false as const,
							errorCode: "CANCELLED" as const,
							error: "User cancelled share sheet",
						},
			),
		};
		const iosFrame = createMockFrame();
		disposers.push(
			installExtBridgeHost(iosFrame.frame, FRAME_SRC, APP_ID, ["files.share"], {
				adapter: iosAdapter,
				accountId: "user-1",
				getAccountId: () => "user-1",
			}),
		);

		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "share-ios-ok",
			action: "shareFile",
			payload: {
				fileName: "doc.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
			},
		});
		expect(
			await iosFrame.waitForMessage((m) => m.requestId === "share-ios-ok"),
		).toMatchObject({
			ok: true,
			action: "shareFile",
			shared: true,
			completionStatus: "completed",
		});

		iosComplete = false;
		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "share-ios-cancel",
			action: "shareFile",
			payload: {
				fileName: "doc.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: makeZipBytes(),
			},
		});
		expect(
			await iosFrame.waitForMessage((m) => m.requestId === "share-ios-cancel"),
		).toMatchObject({
			ok: false,
			action: "shareFile",
			errorCode: "CANCELLED",
		});
	});

	// -------------------------------------------------------------------------
	// Case 13: Uninstall cleanup deletes app drafts cleanly
	// -------------------------------------------------------------------------
	it("13. purges app drafts cleanly on WebHttpAppStoreAdapter.uninstallApp and purgeExtBridgeDraftsForApp", async () => {
		const store = createInMemoryExtBridgeDraftStore();
		setExtBridgeDraftStoreForTests(store);

		const scope = await computeAccountScopeHash("user-uninstall");
		const docKey = "new:99999999-8888-7777-6666-555555555555";
		await store.put(scope, APP_ID, makeDraftRecord(docKey), makeZipBytes("draft"));
		await store.put(
			scope,
			"land.naia.other",
			makeDraftRecord(docKey),
			makeZipBytes("other-app"),
		);

		// Direct purge helper
		const removed = await purgeExtBridgeDraftsForApp(APP_ID, "user-uninstall");
		expect(removed).toBe(1);
		expect((await store.list(scope, APP_ID)).records).toHaveLength(0);
		expect((await store.list(scope, "land.naia.other")).records).toHaveLength(1);

		// Via WebHttpAppStoreAdapter.uninstallApp (anonymous/local-anon scope)
		const anonScope = await computeAccountScopeHash(null);
		await store.put(anonScope, APP_ID, makeDraftRecord(docKey), makeZipBytes("anon-draft"));
		saveConfig({
			provider: "openai",
			apiKey: "",
			model: "gpt-4o-mini",
			installedWebApps: [APP_ID],
		});

		const webStoreAdapter = new WebHttpAppStoreAdapter();
		await webStoreAdapter.uninstallApp(APP_ID);

		expect((await store.list(anonScope, APP_ID)).records).toHaveLength(0);
		// Default adapter remains dependency-free and functional
		const defaultAdapter = createDefaultExtBridgePlatformAdapter(store);
		expect(defaultAdapter.saveCommitMode).toBe("unsupported");
	});

	// -------------------------------------------------------------------------
	// Case 14: Fail-closed live-account verification (explicit options.accountId)
	// -------------------------------------------------------------------------
	it("14. fails closed when explicit options.accountId has no matching live web user (paid & non-paid apps), and succeeds only when live web user matches", async () => {
		const store = createInMemoryExtBridgeDraftStore();
		const adapter = createUnsupportedAdapter(store);
		const docKey = "new:14141414-2222-3333-4444-555555555555";
		const alphaScope = await computeAccountScopeHash("acct-alpha");

		// Pre-seed a draft under acct-alpha to verify zero unauthorized reads/writes
		await store.put(
			alphaScope,
			"land.naia.llm-atlas",
			makeDraftRecord(docKey),
			makeZipBytes("alpha-secret"),
		);

		// (a) Paid app mounted with explicit accountId="acct-alpha" while NO live web user exists -> PERMISSION_DENIED
		const paidNoLive = createMockFrame();
		disposers.push(
			installExtBridgeHost(
				paidNoLive.frame,
				FRAME_SRC,
				"land.naia.llm-atlas",
				["storage"],
				{ adapter, accountId: "acct-alpha" },
			),
		);
		paidNoLive.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "paid-nolive-list",
			action: "draftSync",
			payload: { op: "list" },
		});
		paidNoLive.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "paid-nolive-put",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord("new:14141414-9999-3333-4444-555555555555"),
				bytes: makeZipBytes("unauthorized"),
				docRevision: 1,
			},
		});
		expect(
			await paidNoLive.waitForMessage((m) => m.requestId === "paid-nolive-list"),
		).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
		expect(
			await paidNoLive.waitForMessage((m) => m.requestId === "paid-nolive-put"),
		).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
		// Existing alpha record untouched & no unauthorized write occurred
		expect(
			(await store.list(alphaScope, "land.naia.llm-atlas")).records.map(
				(r) => r.docKey,
			),
		).toEqual([docKey]);

		// (b) Non-paid app mounted with explicit accountId="acct-alpha" while NO live web user exists -> PERMISSION_DENIED
		const freeNoLive = createMockFrame();
		disposers.push(
			installExtBridgeHost(freeNoLive.frame, FRAME_SRC, APP_ID, ["storage"], {
				adapter,
				accountId: "acct-alpha",
			}),
		);
		freeNoLive.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "free-nolive-put",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(docKey),
				bytes: makeZipBytes("unauthorized-free"),
				docRevision: 1,
			},
		});
		expect(
			await freeNoLive.waitForMessage((m) => m.requestId === "free-nolive-put"),
		).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
		expect((await store.list(alphaScope, APP_ID)).records).toHaveLength(0);

		// (c) Paid app mounted with explicit accountId="acct-alpha" AND live localStorage user = "acct-alpha" -> SUCCEEDS
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "acct-alpha");
		const paidLive = createMockFrame();
		disposers.push(
			installExtBridgeHost(
				paidLive.frame,
				FRAME_SRC,
				"land.naia.llm-atlas",
				["storage"],
				{ adapter, accountId: "acct-alpha" },
			),
		);
		paidLive.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "paid-live-list",
			action: "draftSync",
			payload: { op: "list" },
		});
		const liveList = await paidLive.waitForMessage(
			(m) => m.requestId === "paid-live-list",
		);
		expect(liveList).toMatchObject({ ok: true });
		expect((liveList.records as TempRecoveryMetadata[]).map((r) => r.docKey)).toEqual([
			docKey,
		]);

		// Switch live web user to acct-beta -> fails closed + purges acct-alpha drafts
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "acct-beta");
		paidLive.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "paid-switched-list",
			action: "draftSync",
			payload: { op: "list" },
		});
		expect(
			await paidLive.waitForMessage((m) => m.requestId === "paid-switched-list"),
		).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
		expect(
			(await store.list(alphaScope, "land.naia.llm-atlas")).records,
		).toHaveLength(0);
	});

	// -------------------------------------------------------------------------
	// Case 15: Preserve drafts on same-account login/credential refresh; purge on revocation/logout/switch
	// -------------------------------------------------------------------------
	it("15. preserves recovery drafts on same-account naia-web-auth-changed / credential refresh, and purges on active token revocation, logout, or account switch", async () => {
		const store = createInMemoryExtBridgeDraftStore();
		const adapter = createUnsupportedAdapter(store);
		const docKey = "new:15151515-2222-3333-4444-555555555555";

		// 1) Same-account credential refresh preserves drafts
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "user-a");
		localStorage.setItem(
			WEB_REMOTE_KEY_STORAGE_KEY,
			"gw-initial-key-123456",
		);
		const frame1 = createMockFrame();
		const dispose1 = installExtBridgeHost(
			frame1.frame,
			FRAME_SRC,
			APP_ID,
			["storage"],
			{ adapter },
		);
		disposers.push(dispose1);

		frame1.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "refresh-put",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(docKey),
				bytes: makeZipBytes("keep-me"),
				docRevision: 1,
			},
		});
		expect(
			await frame1.waitForMessage((m) => m.requestId === "refresh-put"),
		).toMatchObject({ ok: true });

		// Refresh credential for SAME account "user-a" + dispatch both events
		localStorage.setItem(
			WEB_REMOTE_KEY_STORAGE_KEY,
			"gw-refreshed-key-123456",
		);
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		window.dispatchEvent(
			new StorageEvent("storage", {
				key: WEB_REMOTE_KEY_STORAGE_KEY,
				oldValue: "gw-initial-key-123456",
				newValue: "gw-refreshed-key-123456",
			}),
		);
		await flushMicrotasks();

		// Saved drafts remain intact and bridge stays active
		frame1.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "refresh-get",
			action: "draftSync",
			payload: { op: "get", docKey },
		});
		const getAfterRefresh = await frame1.waitForMessage(
			(m) => m.requestId === "refresh-get",
		);
		expect(getAfterRefresh).toMatchObject({ ok: true });
		expect((getAfterRefresh.record as TempRecoveryMetadata).docKey).toBe(docKey);

		frame1.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "refresh-list",
			action: "draftSync",
			payload: { op: "list" },
		});
		const listAfterRefresh = await frame1.waitForMessage(
			(m) => m.requestId === "refresh-list",
		);
		expect(listAfterRefresh).toMatchObject({ ok: true });
		expect(
			(listAfterRefresh.records as TempRecoveryMetadata[]).map((r) => r.docKey),
		).toEqual([docKey]);

		// 2) Active token revocation (remove WEB_REMOTE_KEY_STORAGE_KEY while user ID lingers) -> purge + PERMISSION_DENIED
		localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		await flushMicrotasks();

		const scopeA = await computeAccountScopeHash("user-a");
		expect((await store.list(scopeA, APP_ID)).records).toHaveLength(0);

		frame1.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "revoked-list",
			action: "draftSync",
			payload: { op: "list" },
		});
		expect(
			await frame1.waitForMessage((m) => m.requestId === "revoked-list"),
		).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });
		dispose1();

		// 3) Logout & account switch ("user-a" -> "user-b") purge outgoing drafts
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "user-a");
		localStorage.setItem(
			WEB_REMOTE_KEY_STORAGE_KEY,
			"gw-second-key-123456",
		);
		const frame2 = createMockFrame();
		disposers.push(
			installExtBridgeHost(frame2.frame, FRAME_SRC, APP_ID, ["storage"], {
				adapter,
			}),
		);
		frame2.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "logout-put",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(docKey, { docRevision: 2 }),
				bytes: makeZipBytes("logout-secret"),
				docRevision: 2,
			},
		});
		expect(
			await frame2.waitForMessage((m) => m.requestId === "logout-put"),
		).toMatchObject({ ok: true });

		// Logout
		localStorage.removeItem(WEB_REMOTE_USER_ID_STORAGE_KEY);
		localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		await flushMicrotasks();

		expect((await store.list(scopeA, APP_ID)).records).toHaveLength(0);
		frame2.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "post-logout-list",
			action: "draftSync",
			payload: { op: "list" },
		});
		expect(
			await frame2.waitForMessage((m) => m.requestId === "post-logout-list"),
		).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });

		// 4) Direct account switch ("user-a" -> "user-b") purges outgoing "user-a" drafts
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "user-a");
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-third-key-123456");
		const frameSwitch = createMockFrame();
		disposers.push(
			installExtBridgeHost(frameSwitch.frame, FRAME_SRC, APP_ID, ["storage"], {
				adapter,
			}),
		);
		frameSwitch.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "switch-put",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(docKey, { docRevision: 3 }),
				bytes: makeZipBytes("switch-secret"),
				docRevision: 3,
			},
		});
		expect(
			await frameSwitch.waitForMessage((m) => m.requestId === "switch-put"),
		).toMatchObject({ ok: true });

		// Switch directly to user-b -> user-a drafts purged, stale handle gets PERMISSION_DENIED, user-b sees 0 records
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "user-b");
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-userb-key-123456");
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		await flushMicrotasks();

		expect((await store.list(scopeA, APP_ID)).records).toHaveLength(0);
		frameSwitch.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "post-switch-stale",
			action: "draftSync",
			payload: { op: "list" },
		});
		expect(
			await frameSwitch.waitForMessage(
				(m) => m.requestId === "post-switch-stale",
			),
		).toMatchObject({ ok: false, errorCode: "PERMISSION_DENIED" });

		const frameB = createMockFrame();
		disposers.push(
			installExtBridgeHost(frameB.frame, FRAME_SRC, APP_ID, ["storage"], {
				adapter,
			}),
		);
		frameB.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "userb-list",
			action: "draftSync",
			payload: { op: "list" },
		});
		expect(
			await frameB.waitForMessage((m) => m.requestId === "userb-list"),
		).toMatchObject({ ok: true, records: [] });
	});

	// -------------------------------------------------------------------------
	// Case 16: Genuine LRU eviction in createWebIndexedDbDraftStore
	// -------------------------------------------------------------------------
	it("16. enforces genuine LRU eviction in createWebIndexedDbDraftStore (get updates recency without mutating savedAtMs)", async () => {
		// Minimal spec-faithful in-test IndexedDB + IDBKeyRange stub
		const backing = new Map<string, { key: unknown[]; value: unknown }>();
		const keyId = (key: unknown[]) => JSON.stringify(key);
		const compareTuple = (a: unknown[], b: unknown[]): number => {
			const len = Math.min(a.length, b.length);
			for (let i = 0; i < len; i++) {
				const sa = String(a[i]);
				const sb = String(b[i]);
				if (sa < sb) return -1;
				if (sa > sb) return 1;
			}
			return a.length - b.length;
		};

		class StubKeyRange {
			constructor(
				readonly lower: unknown[],
				readonly upper: unknown[],
			) {}
			static bound(lower: unknown[], upper: unknown[]) {
				return new StubKeyRange(lower, upper);
			}
		}

		const makeReq = <T>(getResult: () => T) => {
			const req: {
				result: T | undefined;
				error: Error | null;
				onsuccess: ((ev?: unknown) => void) | null;
				onerror: ((ev?: unknown) => void) | null;
			} = { result: undefined, error: null, onsuccess: null, onerror: null };
			queueMicrotask(() => {
				try {
					req.result = getResult();
					req.onsuccess?.({});
				} catch (err) {
					req.error = err instanceof Error ? err : new Error(String(err));
					req.onerror?.({});
				}
			});
			return req;
		};

		const storeNames = new Set<string>();
		const stubDb = {
			objectStoreNames: {
				contains: (name: string) => storeNames.has(name),
			},
			createObjectStore: (name: string) => {
				storeNames.add(name);
				return {};
			},
			transaction: () => {
				let aborted = false;
				const tx: {
					oncomplete: (() => void) | null;
					onerror: (() => void) | null;
					onabort: (() => void) | null;
					error: Error | null;
					abort: () => void;
					objectStore: () => unknown;
				} = {
					oncomplete: null,
					onerror: null,
					onabort: null,
					error: null,
					abort: () => {
						aborted = true;
						queueMicrotask(() => tx.onabort?.());
					},
					objectStore: () => ({
						get: (key: unknown[]) =>
							makeReq(() => {
								const hit = backing.get(keyId(key));
								return hit ? structuredClone(hit.value) : undefined;
							}),
						getKey: (key: unknown[]) =>
							makeReq(() => (backing.has(keyId(key)) ? key : undefined)),
						put: (value: unknown, key: unknown[]) => {
							backing.set(keyId(key), {
								key: [...key],
								value: structuredClone(value),
							});
							return makeReq(() => key);
						},
						delete: (key: unknown[]) => {
							backing.delete(keyId(key));
							return makeReq(() => undefined);
						},
						openCursor: (range?: StubKeyRange) => {
							const req: {
								result: unknown;
								error: Error | null;
								onsuccess: (() => void) | null;
								onerror: (() => void) | null;
							} = {
								result: null,
								error: null,
								onsuccess: null,
								onerror: null,
							};
							const items = Array.from(backing.values())
								.filter(
									(item) =>
										!range ||
										(compareTuple(item.key, range.lower) >= 0 &&
											compareTuple(item.key, range.upper) <= 0),
								)
								.sort((a, b) => compareTuple(a.key, b.key));
							let idx = 0;
							const step = () => {
								queueMicrotask(() => {
									if (idx >= items.length) {
										req.result = null;
										req.onsuccess?.();
										return;
									}
									const current = items[idx++];
									req.result = {
										key: current.key,
										value: structuredClone(current.value),
										delete: () => {
											backing.delete(keyId(current.key));
										},
										continue: () => step(),
									};
									req.onsuccess?.();
								});
							};
							step();
							return req;
						},
					}),
				};
				setTimeout(() => {
					if (!aborted) tx.oncomplete?.();
				}, 0);
				return tx;
			},
		};

		Object.defineProperty(globalThis, "IDBKeyRange", {
			value: StubKeyRange,
			configurable: true,
			writable: true,
		});
		Object.defineProperty(globalThis, "indexedDB", {
			value: {
				open: () => {
					const req: {
						result: unknown;
						error: Error | null;
						onupgradeneeded: (() => void) | null;
						onsuccess: (() => void) | null;
						onerror: (() => void) | null;
					} = {
						result: stubDb,
						error: null,
						onupgradeneeded: null,
						onsuccess: null,
						onerror: null,
					};
					queueMicrotask(() => {
						req.onupgradeneeded?.();
						req.onsuccess?.();
					});
					return req;
				},
			},
			configurable: true,
			writable: true,
		});

		let nowMs = 1_000;
		const idbStore = createWebIndexedDbDraftStore({
			maxSnapshots: 2,
			ttlDays: 7,
			now: () => nowMs,
		});
		const scope = await computeAccountScopeHash("idb-user");
		const k1 = "new:16000001-0000-0000-0000-000000000001";
		const k2 = "new:16000002-0000-0000-0000-000000000002";
		const k3 = "new:16000003-0000-0000-0000-000000000003";

		// t=1000: put(k1)
		await idbStore.put(
			scope,
			APP_ID,
			makeDraftRecord(k1, { savedAtMs: 1_000 }),
			makeZipBytes("idb-1"),
		);
		// t=2000: put(k2)
		nowMs = 2_000;
		await idbStore.put(
			scope,
			APP_ID,
			makeDraftRecord(k2, { savedAtMs: 2_000 }),
			makeZipBytes("idb-2"),
		);
		// t=3000: get(k1) touches k1 recency without mutating savedAtMs
		nowMs = 3_000;
		const touched = await idbStore.get(scope, APP_ID, k1);
		expect(touched.record?.savedAtMs).toBe(1_000);

		// t=4000: put(k3) -> MUST evict k2 (least recently used), NOT k1!
		nowMs = 4_000;
		await idbStore.put(
			scope,
			APP_ID,
			makeDraftRecord(k3, { savedAtMs: 4_000 }),
			makeZipBytes("idb-3"),
		);

		expect((await idbStore.get(scope, APP_ID, k2)).record).toBeNull();
		const k1After = await idbStore.get(scope, APP_ID, k1);
		expect(k1After.record?.savedAtMs).toBe(1_000);
		const k3After = await idbStore.get(scope, APP_ID, k3);
		expect(k3After.record?.savedAtMs).toBe(4_000);

		const listed = await idbStore.list(scope, APP_ID);
		expect(listed.records.map((r) => r.docKey)).toEqual([k3, k1]);
	});

	// -------------------------------------------------------------------------
	// Case 17: End-to-end JSON-serializable Capacitor native plugin boundary
	// -------------------------------------------------------------------------
	it("17. exercises 100% JSON-serializable CapacitorNaiaExtBridgePlugin end-to-end through createDefaultExtBridgePlatformAdapter() and installExtBridgeHost()", async () => {
		const jsonRoundTrip = <T>(val: T): T =>
			val === undefined ? val : (JSON.parse(JSON.stringify(val)) as T);

		// Helper that enforces strict JSON-only serialization on every native plugin call
		const wrapJsonRpc = <Args, Ret>(
			fn: (args: Args) => Promise<Ret> | Ret,
		): ((args: Args) => Promise<Ret>) => {
			return async (args: Args) => {
				const serializedArgs = jsonRoundTrip(args);
				const res = await fn(serializedArgs);
				return jsonRoundTrip(res);
			};
		};

		// (a) atomic_export full commit + pre-present cancel + openFile/shareFile + all 7 cohesive native draft methods
		const stagedFiles = new Map<string, { fileName: string; bytesBase64: string; docRevision?: number }>();
		const nativeDrafts = new Map<
			string,
			{
				accountScopeHash: string;
				appId: string;
				record: TempRecoveryMetadata;
				bytesBase64: string;
			}
		>();
		let stageCounter = 0;
		const presentedStageIds: string[] = [];
		const cleanedStageIds: string[] = [];
		const sharedFiles: Array<{ fileName: string; bytesBase64: string }> = [];
		const nativeDraftCalls: string[] = [];

		const sampleOpenBytes = makeZipBytes("native-opened-binary-\x00\xff\x7f");
		const atomicPlugin: CapacitorNaiaExtBridgePlugin = {
			saveCommitMode: "atomic_export",
			openFile: wrapJsonRpc(async () => ({
				ok: true as const,
				fileName: "from-ios.docx",
				bytesBase64: uint8ArrayToBase64(sampleOpenBytes),
				source: "local-file" as const,
				sourcePath: "inbox/from-ios.docx",
			})),
			stageAtomicExport: wrapJsonRpc(async (req) => {
				const stageId = `stage-${++stageCounter}`;
				stagedFiles.set(stageId, {
					fileName: req.fileName,
					bytesBase64: req.bytesBase64,
					docRevision: req.docRevision,
				});
				return { ok: true as const, stageId };
			}),
			presentAtomicExport: wrapJsonRpc(async ({ stageId }) => {
				presentedStageIds.push(stageId);
				const staged = stagedFiles.get(stageId);
				return {
					ok: true as const,
					confirmed: true,
					savedPath: `/ios/${staged?.fileName ?? "unknown"}`,
					docRevision: staged?.docRevision,
				};
			}),
			cleanupAtomicExport: wrapJsonRpc(async ({ stageId }) => {
				cleanedStageIds.push(stageId);
				stagedFiles.delete(stageId);
				return { ok: true };
			}),
			shareFile: wrapJsonRpc(async (req) => {
				sharedFiles.push({
					fileName: req.fileName,
					bytesBase64: req.bytesBase64,
				});
				return {
					ok: true as const,
					shared: true,
					completionStatus: "completed" as const,
				};
			}),
			draftProbe: wrapJsonRpc(async () => {
				nativeDraftCalls.push("draftProbe");
				return {
					available: true,
					maxBytesPerSnapshot: 26_214_400,
					maxSnapshots: 5,
					ttlDays: 7,
				};
			}),
			draftPut: wrapJsonRpc(async (args) => {
				nativeDraftCalls.push("draftPut");
				nativeDrafts.set(
					`${args.accountScopeHash}:${args.appId}:${args.record.docKey}`,
					{
						accountScopeHash: args.accountScopeHash,
						appId: args.appId,
						record: args.record,
						bytesBase64: args.bytesBase64,
					},
				);
				return { savedAtMs: args.record.savedAtMs };
			}),
			draftGet: wrapJsonRpc(async (args) => {
				nativeDraftCalls.push("draftGet");
				const hit = nativeDrafts.get(
					`${args.accountScopeHash}:${args.appId}:${args.docKey}`,
				);
				if (!hit) return { record: null };
				return { record: hit.record, bytesBase64: hit.bytesBase64 };
			}),
			draftList: wrapJsonRpc(async (args) => {
				nativeDraftCalls.push("draftList");
				const records: TempRecoveryMetadata[] = [];
				for (const entry of nativeDrafts.values()) {
					if (
						entry.accountScopeHash !== args.accountScopeHash ||
						entry.appId !== args.appId
					) {
						continue;
					}
					if (
						args.keyPrefix !== undefined &&
						!entry.record.docKey.startsWith(args.keyPrefix)
					) {
						continue;
					}
					records.push(entry.record);
				}
				return { records };
			}),
			draftDiscard: wrapJsonRpc(async (args) => {
				nativeDraftCalls.push("draftDiscard");
				const key = `${args.accountScopeHash}:${args.appId}:${args.docKey}`;
				return { discarded: nativeDrafts.delete(key) };
			}),
			purgeApp: wrapJsonRpc(async (args) => {
				nativeDraftCalls.push("purgeApp");
				let removed = 0;
				for (const [k, entry] of nativeDrafts) {
					if (
						entry.accountScopeHash === args.accountScopeHash &&
						entry.appId === args.appId
					) {
						nativeDrafts.delete(k);
						removed += 1;
					}
				}
				return { removed };
			}),
			purgeAccount: wrapJsonRpc(async (args) => {
				nativeDraftCalls.push("purgeAccount");
				let removed = 0;
				for (const [k, entry] of nativeDrafts) {
					if (entry.accountScopeHash === args.accountScopeHash) {
						nativeDrafts.delete(k);
						removed += 1;
					}
				}
				return { removed };
			}),
		};

		Object.defineProperty(window, "Capacitor", {
			value: {
				isNativePlatform: () => true,
				getPlatform: () => "ios",
				Plugins: { NaiaExtBridge: atomicPlugin },
			},
			configurable: true,
			writable: true,
		});

		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "ios-user");
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-ios-key-123456");

		const iosAdapter = createDefaultExtBridgePlatformAdapter();
		expect(iosAdapter.saveCommitMode).toBe("atomic_export");

		const iosFrame = createMockFrame();
		disposers.push(
			installExtBridgeHost(
				iosFrame.frame,
				FRAME_SRC,
				APP_ID,
				["files.pick", "downloads", "files.share", "storage"],
				{
					adapter: iosAdapter,
				},
			),
		);

		// (a1) atomic_export full commit
		const saveBytes = makeZipBytes("ios-atomic-save-payload");
		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-ae-commit",
			action: "saveCopy",
			payload: {
				fileName: "ios-out.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: saveBytes,
				docRevision: 11,
				supportsCommitHandshake: true,
			},
		});
		await iosFrame.waitForMessage(
			(m) => m.requestId === "cap-ae-commit" && m.event === "readyToPresent",
		);
		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-ae-cp",
			action: "commitPresent",
			payload: { targetRequestId: "cap-ae-commit" },
		});
		const aeFinal = await iosFrame.waitForMessage(
			(m) => m.requestId === "cap-ae-commit" && m.ok === true,
		);
		expect(aeFinal).toMatchObject({
			ok: true,
			confirmed: true,
			savedPath: "/ios/ios-out.docx",
			docRevision: 11,
		});
		expect(presentedStageIds).toEqual(["stage-1"]);
		expect(cleanedStageIds).toEqual(["stage-1"]);

		// (a2) atomic_export pre-present cancel
		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-ae-cancel",
			action: "saveCopy",
			payload: {
				fileName: "cancel-me.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: saveBytes,
				supportsCommitHandshake: true,
			},
		});
		await iosFrame.waitForMessage(
			(m) => m.requestId === "cap-ae-cancel" && m.event === "readyToPresent",
		);
		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-ae-cancel-cmd",
			action: "cancel",
			payload: { targetRequestId: "cap-ae-cancel" },
		});
		expect(
			await iosFrame.waitForMessage(
				(m) => m.requestId === "cap-ae-cancel" && m.ok === false,
			),
		).toMatchObject({ ok: false, errorCode: "CANCELLED" });
		expect(presentedStageIds).toEqual(["stage-1"]); // stage-2 NEVER presented
		expect(cleanedStageIds).toEqual(["stage-1", "stage-2"]);

		// (a3) openFile, shareFile, and draftSync.put/get byte-exact base64 round-trip
		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-open",
			action: "openFile",
			payload: { accept: [".docx"] },
		});
		const openRes = await iosFrame.waitForMessage(
			(m) => m.requestId === "cap-open",
		);
		expect(openRes).toMatchObject({
			ok: true,
			fileName: "from-ios.docx",
			sourcePath: "inbox/from-ios.docx",
		});
		expect(Array.from(openRes.bytes as Uint8Array)).toEqual(
			Array.from(sampleOpenBytes),
		);

		const sharePayloadBytes = makeZipBytes("share-binary-\x01\x02\xfe\xff");
		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-share",
			action: "shareFile",
			payload: {
				fileName: "shared.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: sharePayloadBytes,
			},
		});
		expect(
			await iosFrame.waitForMessage((m) => m.requestId === "cap-share"),
		).toMatchObject({ ok: true, shared: true, completionStatus: "completed" });
		expect(
			Array.from(base64ToUint8Array(sharedFiles[0].bytesBase64)),
		).toEqual(Array.from(sharePayloadBytes));

		const capDocKey = "new:17171717-2222-3333-4444-555555555555";
		const draftPayloadBytes = new Uint8Array(70_000); // > 32 KiB chunk size to exercise chunked base64
		for (let i = 0; i < draftPayloadBytes.length; i++) {
			draftPayloadBytes[i] = i & 0xff;
		}

		// probe -> put -> get (byte-exact) -> list (contains saved draft) -> discard -> list (empty)
		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-draft-probe",
			action: "draftSync",
			payload: { op: "probe" },
		});
		expect(
			await iosFrame.waitForMessage((m) => m.requestId === "cap-draft-probe"),
		).toMatchObject({
			ok: true,
			available: true,
			maxBytesPerSnapshot: 26_214_400,
			maxSnapshots: 5,
			ttlDays: 7,
		});

		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-draft-put",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(capDocKey, { savedAtMs: 55_555 }),
				bytes: draftPayloadBytes,
				docRevision: 1,
			},
		});
		expect(
			await iosFrame.waitForMessage((m) => m.requestId === "cap-draft-put"),
		).toMatchObject({ ok: true, savedAtMs: 55_555 });

		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-draft-get",
			action: "draftSync",
			payload: { op: "get", docKey: capDocKey },
		});
		const capDraftGet = await iosFrame.waitForMessage(
			(m) => m.requestId === "cap-draft-get",
		);
		expect(capDraftGet).toMatchObject({ ok: true });
		expect(Array.from(capDraftGet.bytes as Uint8Array)).toEqual(
			Array.from(draftPayloadBytes),
		);

		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-draft-list-1",
			action: "draftSync",
			payload: { op: "list" },
		});
		const capDraftList1 = await iosFrame.waitForMessage(
			(m) => m.requestId === "cap-draft-list-1",
		);
		expect(capDraftList1).toMatchObject({ ok: true });
		expect(
			(capDraftList1.records as TempRecoveryMetadata[]).map((r) => r.docKey),
		).toEqual([capDocKey]);

		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-draft-discard",
			action: "draftSync",
			payload: { op: "discard", docKey: capDocKey },
		});
		expect(
			await iosFrame.waitForMessage((m) => m.requestId === "cap-draft-discard"),
		).toMatchObject({ ok: true, discarded: true });

		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-draft-list-empty",
			action: "draftSync",
			payload: { op: "list" },
		});
		expect(
			await iosFrame.waitForMessage(
				(m) => m.requestId === "cap-draft-list-empty",
			),
		).toMatchObject({ ok: true, records: [] });

		// put again -> purgeApp removes native draft
		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-draft-put-2",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(capDocKey, { savedAtMs: 55_556, docRevision: 2 }),
				bytes: makeZipBytes("for-purge-app"),
				docRevision: 2,
			},
		});
		expect(
			await iosFrame.waitForMessage((m) => m.requestId === "cap-draft-put-2"),
		).toMatchObject({ ok: true });
		expect(nativeDrafts.size).toBe(1);

		const removedByAppPurge = await purgeExtBridgeDraftsForApp(
			APP_ID,
			"ios-user",
		);
		expect(removedByAppPurge).toBe(1);
		expect(nativeDrafts.size).toBe(0);

		// put again -> logout/account-switch triggers plugin.purgeAccount and clears native drafts (0 remaining)
		iosFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-draft-put-3",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(capDocKey, { savedAtMs: 55_557, docRevision: 3 }),
				bytes: makeZipBytes("for-logout-purge"),
				docRevision: 3,
			},
		});
		expect(
			await iosFrame.waitForMessage((m) => m.requestId === "cap-draft-put-3"),
		).toMatchObject({ ok: true });
		expect(nativeDrafts.size).toBe(1);

		// Simulate logout / account switch
		localStorage.removeItem(WEB_REMOTE_USER_ID_STORAGE_KEY);
		localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		await flushMicrotasks();

		expect(nativeDrafts.size).toBe(0);
		expect(nativeDraftCalls).toEqual(
			expect.arrayContaining([
				"draftProbe",
				"draftPut",
				"draftGet",
				"draftList",
				"draftDiscard",
				"purgeApp",
				"purgeAccount",
			]),
		);

		// (b) two_phase full commit + pre-commit cancel
		let sessionCounter = 0;
		const sessions = new Map<string, { fileName: string; docRevision?: number }>();
		const committedSessions: string[] = [];
		const abortedSessions: string[] = [];

		const twoPhasePlugin: CapacitorNaiaExtBridgePlugin = {
			saveCommitMode: "two_phase",
			prepareTwoPhaseSave: wrapJsonRpc(async (req) => {
				const sessionId = `sess-${++sessionCounter}`;
				sessions.set(sessionId, {
					fileName: req.fileName,
					docRevision: req.docRevision,
				});
				return { ok: true as const, sessionId };
			}),
			commitTwoPhaseSave: wrapJsonRpc(async ({ sessionId }) => {
				committedSessions.push(sessionId);
				const s = sessions.get(sessionId);
				return {
					ok: true as const,
					confirmed: true,
					savedPath: `/android/${s?.fileName ?? "unknown"}`,
					docRevision: s?.docRevision,
				};
			}),
			abortTwoPhaseSave: wrapJsonRpc(async ({ sessionId }) => {
				abortedSessions.push(sessionId);
				sessions.delete(sessionId);
				return { ok: true };
			}),
		};

		Object.defineProperty(window, "Capacitor", {
			value: {
				isNativePlatform: () => true,
				getPlatform: () => "android",
				Plugins: { NaiaExtBridge: twoPhasePlugin },
			},
			configurable: true,
			writable: true,
		});

		const androidAdapter = createDefaultExtBridgePlatformAdapter();
		expect(androidAdapter.saveCommitMode).toBe("two_phase");
		const androidFrame = createMockFrame();
		disposers.push(
			installExtBridgeHost(
				androidFrame.frame,
				FRAME_SRC,
				APP_ID,
				["downloads"],
				{
					adapter: androidAdapter,
					accountId: "android-user",
					getAccountId: () => "android-user",
				},
			),
		);

		// (b1) two_phase full commit
		androidFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-tp-commit",
			action: "saveCopy",
			payload: {
				fileName: "android-out.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: saveBytes,
				docRevision: 22,
				supportsCommitHandshake: true,
			},
		});
		await androidFrame.waitForMessage(
			(m) => m.requestId === "cap-tp-commit" && m.event === "readyToCommit",
		);
		androidFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-tp-cs",
			action: "commitSave",
			payload: { targetRequestId: "cap-tp-commit" },
		});
		expect(
			await androidFrame.waitForMessage(
				(m) => m.requestId === "cap-tp-commit" && m.ok === true,
			),
		).toMatchObject({
			ok: true,
			confirmed: true,
			savedPath: "/android/android-out.docx",
			docRevision: 22,
		});
		expect(committedSessions).toEqual(["sess-1"]);
		expect(abortedSessions).toEqual([]);

		// (b2) two_phase pre-commit cancel
		androidFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-tp-cancel",
			action: "saveCopy",
			payload: {
				fileName: "android-cancel.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: saveBytes,
				supportsCommitHandshake: true,
			},
		});
		await androidFrame.waitForMessage(
			(m) => m.requestId === "cap-tp-cancel" && m.event === "readyToCommit",
		);
		androidFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-tp-cancel-cmd",
			action: "cancel",
			payload: { targetRequestId: "cap-tp-cancel" },
		});
		expect(
			await androidFrame.waitForMessage(
				(m) => m.requestId === "cap-tp-cancel" && m.ok === false,
			),
		).toMatchObject({ ok: false, errorCode: "CANCELLED" });
		expect(committedSessions).toEqual(["sess-1"]); // sess-2 NOT committed
		expect(abortedSessions).toEqual(["sess-2"]);

		// (c) Partial-triplet plugin falls back to UNSUPPORTED_HOST
		const partialPlugin: CapacitorNaiaExtBridgePlugin = {
			saveCommitMode: "atomic_export",
			stageAtomicExport: wrapJsonRpc(async () => ({
				ok: true as const,
				stageId: "partial-1",
			})),
			// Missing presentAtomicExport & cleanupAtomicExport!
		};
		Object.defineProperty(window, "Capacitor", {
			value: {
				isNativePlatform: () => true,
				getPlatform: () => "ios",
				Plugins: { NaiaExtBridge: partialPlugin },
			},
			configurable: true,
			writable: true,
		});
		const partialAdapter = createDefaultExtBridgePlatformAdapter();
		expect(partialAdapter.saveCommitMode).toBe("unsupported");

		const partialFrame = createMockFrame();
		disposers.push(
			installExtBridgeHost(
				partialFrame.frame,
				FRAME_SRC,
				APP_ID,
				["downloads"],
				{
					adapter: partialAdapter,
					accountId: "ios-user",
					getAccountId: () => "ios-user",
				},
			),
		);
		partialFrame.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "cap-partial-save",
			action: "saveCopy",
			payload: {
				fileName: "partial.docx",
				mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: saveBytes,
				supportsCommitHandshake: true,
			},
		});
		expect(
			await partialFrame.waitForMessage(
				(m) => m.requestId === "cap-partial-save",
			),
		).toMatchObject({ ok: false, errorCode: "UNSUPPORTED_HOST" });
	});

	// -------------------------------------------------------------------------
	// Case 18: Partial native draft plugin cohesively falls back to fallbackStore
	// -------------------------------------------------------------------------
	it("18. routes ALL 7 draft operations cohesively to fallbackStore with 0 native calls when Capacitor plugin implements only a partial draft subset", async () => {
		const fallbackStore = createInMemoryExtBridgeDraftStore();
		const spyProbe = vi.spyOn(fallbackStore, "probe");
		const spyPut = vi.spyOn(fallbackStore, "put");
		const spyGet = vi.spyOn(fallbackStore, "get");
		const spyList = vi.spyOn(fallbackStore, "list");
		const spyDiscard = vi.spyOn(fallbackStore, "discard");
		const spyPurgeApp = vi.spyOn(fallbackStore, "purgeApp");
		const spyPurgeAccount = vi.spyOn(fallbackStore, "purgeAccount");

		const nativeDraftPutSpy = vi.fn(async () => ({ savedAtMs: 99_999 }));
		const nativeDraftGetSpy = vi.fn(async () => ({ record: null }));

		// Partial plugin: exposes ONLY draftPut + draftGet, omitting draftProbe/draftList/draftDiscard/purgeApp/purgeAccount
		const partialDraftPlugin: CapacitorNaiaExtBridgePlugin = {
			saveCommitMode: "unsupported",
			draftPut: nativeDraftPutSpy,
			draftGet: nativeDraftGetSpy,
		};

		Object.defineProperty(window, "Capacitor", {
			value: {
				isNativePlatform: () => true,
				getPlatform: () => "ios",
				Plugins: { NaiaExtBridge: partialDraftPlugin },
			},
			configurable: true,
			writable: true,
		});

		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "partial-user");
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-partial-key-123456");

		const adapter = createDefaultExtBridgePlatformAdapter(fallbackStore);
		expect(adapter.draftStore).toBe(fallbackStore);

		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(harness.frame, FRAME_SRC, APP_ID, ["storage"], {
				adapter,
			}),
		);

		const docKey = "new:18181818-2222-3333-4444-555555555555";
		const payloadBytes = makeZipBytes("cohesive-fallback-payload");
		const baseNowMs = Date.now();

		// 1. probe
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "partial-probe",
			action: "draftSync",
			payload: { op: "probe" },
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "partial-probe"),
		).toMatchObject({ ok: true, available: true });

		// 2. put
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "partial-put-1",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(docKey, { savedAtMs: baseNowMs }),
				bytes: payloadBytes,
				docRevision: 1,
			},
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "partial-put-1"),
		).toMatchObject({ ok: true, savedAtMs: baseNowMs });

		// 3. get (byte-exact from fallbackStore)
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "partial-get-1",
			action: "draftSync",
			payload: { op: "get", docKey },
		});
		const getRes = await harness.waitForMessage(
			(m) => m.requestId === "partial-get-1",
		);
		expect(getRes).toMatchObject({ ok: true });
		expect(Array.from(getRes.bytes as Uint8Array)).toEqual(
			Array.from(payloadBytes),
		);

		// 4. list (must see the saved draft — no split-brain disappearance!)
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "partial-list-1",
			action: "draftSync",
			payload: { op: "list" },
		});
		const listRes = await harness.waitForMessage(
			(m) => m.requestId === "partial-list-1",
		);
		expect(listRes).toMatchObject({ ok: true });
		expect(
			(listRes.records as TempRecoveryMetadata[]).map((r) => r.docKey),
		).toEqual([docKey]);

		// 5. discard + list (empty)
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "partial-discard",
			action: "draftSync",
			payload: { op: "discard", docKey },
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "partial-discard"),
		).toMatchObject({ ok: true, discarded: true });

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "partial-list-empty",
			action: "draftSync",
			payload: { op: "list" },
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "partial-list-empty"),
		).toMatchObject({ ok: true, records: [] });

		// 6. put again + purgeApp
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "partial-put-2",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(docKey, { savedAtMs: baseNowMs + 1, docRevision: 2 }),
				bytes: payloadBytes,
				docRevision: 2,
			},
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "partial-put-2"),
		).toMatchObject({ ok: true });

		const scope = await computeAccountScopeHash("partial-user");
		expect(await adapter.purgeApp(scope, APP_ID)).toBe(1);
		expect((await fallbackStore.list(scope, APP_ID)).records).toHaveLength(0);

		// 7. put again + logout/account-switch purges from fallbackStore
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "partial-put-3",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(docKey, { savedAtMs: baseNowMs + 2, docRevision: 3 }),
				bytes: payloadBytes,
				docRevision: 3,
			},
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "partial-put-3"),
		).toMatchObject({ ok: true });
		expect((await fallbackStore.list(scope, APP_ID)).records).toHaveLength(1);

		localStorage.removeItem(WEB_REMOTE_USER_ID_STORAGE_KEY);
		localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		await flushMicrotasks();

		expect((await fallbackStore.list(scope, APP_ID)).records).toHaveLength(0);

		// Assert ALL 7 operations routed cohesively to fallbackStore and 0 calls hit partial native methods
		expect(spyProbe).toHaveBeenCalledTimes(1);
		expect(spyPut).toHaveBeenCalledTimes(3);
		expect(spyGet).toHaveBeenCalledTimes(1);
		expect(spyList).toHaveBeenCalled();
		expect(spyDiscard).toHaveBeenCalledTimes(1);
		expect(spyPurgeApp).toHaveBeenCalledTimes(1);
		expect(spyPurgeAccount).toHaveBeenCalledTimes(1);
		expect(nativeDraftPutSpy).toHaveBeenCalledTimes(0);
		expect(nativeDraftGetSpy).toHaveBeenCalledTimes(0);
	});

	// -------------------------------------------------------------------------
	// Case 19: Desktop Tauri adapter openFile (success, CANCELLED, malformed base64)
	// -------------------------------------------------------------------------
	it("19. createTauriPlatformAdapter handles openFile base64 round-trip, CANCELLED, and malformed base64 -> IO_ERROR", async () => {
		const docBytes = makeZipBytes("tauri-open-file-content");
		let mode: "ok" | "cancel" | "bad-b64" = "ok";

		const invokeSpy = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
			expect(cmd).toBe("ext_bridge_open_file");
			expect(args).toEqual({ accept: [".docx", ".hwpx"] });
			if (mode === "ok") {
				return {
					ok: true,
					fileName: "contract.docx",
					bytesBase64: uint8ArrayToBase64(docBytes),
					source: "host-file",
					sourcePath: "docs/contract.docx",
				};
			}
			if (mode === "cancel") {
				return {
					ok: false,
					errorCode: "CANCELLED",
					error: "User cancelled file picker",
				};
			}
			return {
				ok: true,
				fileName: "broken.docx",
				bytesBase64: "!!!not-valid-base64!!!",
				source: "local-file",
				sourcePath: null,
			};
		});

		const adapter = createTauriPlatformAdapter(invokeSpy as TauriInvokeFn);
		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(harness.frame, FRAME_SRC, APP_ID, ["files.pick"], {
				adapter,
				accountId: "desktop-user",
				getAccountId: () => "desktop-user",
			}),
		);

		// 1. Success round-trip
		mode = "ok";
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tauri-open-ok",
			action: "openFile",
			payload: { accept: [".docx", ".hwpx"] },
		});
		const okReply = await harness.waitForMessage(
			(m) => m.requestId === "tauri-open-ok",
		);
		expect(okReply).toMatchObject({
			ok: true,
			action: "openFile",
			fileName: "contract.docx",
			source: "host-file",
			sourcePath: "docs/contract.docx",
		});
		expect(Array.from(okReply.bytes as Uint8Array)).toEqual(
			Array.from(docBytes),
		);

		// 2. CANCELLED
		mode = "cancel";
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tauri-open-cancel",
			action: "openFile",
			payload: { accept: [".docx", ".hwpx"] },
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "tauri-open-cancel"),
		).toMatchObject({
			ok: false,
			action: "openFile",
			errorCode: "CANCELLED",
		});

		// 3. Malformed base64 -> IO_ERROR
		mode = "bad-b64";
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tauri-open-bad-b64",
			action: "openFile",
			payload: { accept: [".docx", ".hwpx"] },
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "tauri-open-bad-b64"),
		).toMatchObject({
			ok: false,
			action: "openFile",
			errorCode: "IO_ERROR",
		});
	});

	// -------------------------------------------------------------------------
	// Case 20: Desktop Tauri adapter two_phase saveCopy (commit & abort paths)
	// -------------------------------------------------------------------------
	it("20. createTauriPlatformAdapter runs full two_phase saveCopy commit lifecycle and abort path with 0 commit calls", async () => {
		const saveBytes = makeZipBytes("tauri-two-phase-save");
		const committedSessions: string[] = [];
		const abortedSessions: string[] = [];
		let seq = 0;

		const invokeSpy = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
			if (cmd === "ext_bridge_prepare_save_copy") {
				seq += 1;
				expect(base64ToUint8Array(String(args?.bytesBase64))).toEqual(saveBytes);
				return { ok: true, sessionId: `tauri-sess-${seq}` };
			}
			if (cmd === "ext_bridge_commit_save_copy") {
				const sid = String(args?.sessionId);
				committedSessions.push(sid);
				return {
					ok: true,
					confirmed: true,
					savedPath: `/Users/demo/${sid}.docx`,
					docRevision: 15,
				};
			}
			if (cmd === "ext_bridge_abort_save_copy") {
				abortedSessions.push(String(args?.sessionId));
				return { ok: true, aborted: true };
			}
			throw new Error(`Unexpected command: ${cmd}`);
		});

		const adapter = createTauriPlatformAdapter(invokeSpy as TauriInvokeFn);
		expect(adapter.saveCommitMode).toBe("two_phase");
		expect(
			await adapter.shareFile({
				fileName: "a.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: saveBytes,
			}),
		).toMatchObject({ ok: false, errorCode: "UNSUPPORTED_HOST" });

		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(harness.frame, FRAME_SRC, APP_ID, ["downloads"], {
				adapter,
				accountId: "desktop-user",
				getAccountId: () => "desktop-user",
			}),
		);

		// (a) Full commit lifecycle
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tauri-save-commit",
			action: "saveCopy",
			payload: {
				fileName: "final.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: saveBytes,
				docRevision: 15,
				supportsCommitHandshake: true,
			},
		});

		const openedEvt = await harness.waitForMessage(
			(m) => m.requestId === "tauri-save-commit" && m.event === "dialogOpened",
		);
		expect(openedEvt.payload).toEqual({ commitMode: "two_phase" });

		await harness.waitForMessage(
			(m) => m.requestId === "tauri-save-commit" && m.event === "readyToCommit",
		);
		expect(committedSessions).toEqual([]);

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tauri-save-commit-ack",
			action: "commitSave",
			payload: { targetRequestId: "tauri-save-commit" },
		});

		const commitReply = await harness.waitForMessage(
			(m) => m.requestId === "tauri-save-commit" && m.ok === true,
		);
		expect(commitReply).toMatchObject({
			ok: true,
			action: "saveCopy",
			confirmed: true,
			savedPath: "/Users/demo/tauri-sess-1.docx",
			docRevision: 15,
		});
		expect(committedSessions).toEqual(["tauri-sess-1"]);
		expect(abortedSessions).toEqual([]);

		// (b) Guest cancel -> ext_bridge_abort_save_copy with 0 additional commit calls
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tauri-save-abort",
			action: "saveCopy",
			payload: {
				fileName: "aborted.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes: saveBytes,
				docRevision: 16,
				supportsCommitHandshake: true,
			},
		});

		await harness.waitForMessage(
			(m) => m.requestId === "tauri-save-abort" && m.event === "readyToCommit",
		);

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "tauri-save-abort-cmd",
			action: "cancel",
			payload: { targetRequestId: "tauri-save-abort" },
		});

		const abortReply = await harness.waitForMessage(
			(m) => m.requestId === "tauri-save-abort" && m.ok === false,
		);
		expect(abortReply).toMatchObject({
			ok: false,
			action: "saveCopy",
			errorCode: "CANCELLED",
		});
		expect(committedSessions).toEqual(["tauri-sess-1"]);
		expect(abortedSessions).toEqual(["tauri-sess-2"]);
	});

	// -------------------------------------------------------------------------
	// Case 21: Desktop Tauri adapter all 7 draftSync commands + QUOTA_EXCEEDED
	// -------------------------------------------------------------------------
	it("21. createTauriPlatformAdapter routes all 7 draftSync/purge commands and propagates QUOTA_EXCEEDED cleanly", async () => {
		const nowMs = Date.now();
		const backing = createInMemoryExtBridgeDraftStore({
			quotaBytes: 40,
			maxSnapshots: 5,
			ttlDays: 7,
			now: () => nowMs,
		});
		const calledCmds: string[] = [];

		const invokeSpy = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
			calledCmds.push(cmd);
			const scope = String(args?.accountScopeHash ?? "");
			const appId = String(args?.appId ?? "");
			try {
				switch (cmd) {
					case "ext_bridge_draft_probe":
						return { ok: true, ...(await backing.probe(scope, appId)) };
					case "ext_bridge_draft_put": {
						const res = await backing.put(
							scope,
							appId,
							args?.record as TempRecoveryMetadata,
							base64ToUint8Array(String(args?.bytesBase64 ?? "")),
						);
						return { ok: true, ...res };
					}
					case "ext_bridge_draft_get": {
						const res = await backing.get(
							scope,
							appId,
							String(args?.docKey ?? ""),
						);
						return {
							ok: true,
							record: res.record,
							...(res.bytes
								? { bytesBase64: uint8ArrayToBase64(res.bytes) }
								: {}),
						};
					}
					case "ext_bridge_draft_list":
						return {
							ok: true,
							...(await backing.list(
								scope,
								appId,
								args?.keyPrefix as string | undefined,
							)),
						};
					case "ext_bridge_draft_discard":
						return {
							ok: true,
							...(await backing.discard(
								scope,
								appId,
								String(args?.docKey ?? ""),
							)),
						};
					case "ext_bridge_draft_purge_app":
						return {
							ok: true,
							removed: await backing.purgeApp(scope, appId),
						};
					case "ext_bridge_draft_purge_account":
						return {
							ok: true,
							removed: await backing.purgeAccount(scope),
						};
					default:
						throw new Error(`Unexpected command: ${cmd}`);
				}
			} catch (err) {
				const code = (err as { code?: string })?.code ?? "IO_ERROR";
				return {
					ok: false,
					errorCode: code,
					error: err instanceof Error ? err.message : String(err),
				};
			}
		});

		const adapter = createTauriPlatformAdapter(invokeSpy as TauriInvokeFn);
		const harness = createMockFrame();
		disposers.push(
			installExtBridgeHost(harness.frame, FRAME_SRC, APP_ID, ["storage"], {
				adapter,
				accountId: "desktop-draft-user",
				getAccountId: () => "desktop-draft-user",
			}),
		);

		const k1 = "new:21000001-0000-0000-0000-000000000001";
		const k2 = "new:21000002-0000-0000-0000-000000000002";
		const smallBytes = new Uint8Array(20).fill(7);
		const overflowBytes = new Uint8Array(30).fill(8);

		// 1. probe
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "td-probe",
			action: "draftSync",
			payload: { op: "probe" },
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "td-probe"),
		).toMatchObject({ ok: true, available: true, maxSnapshots: 5, ttlDays: 7 });

		// 2. put (20 bytes -> ok)
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "td-put-1",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(k1, { savedAtMs: nowMs }),
				bytes: smallBytes,
				docRevision: 1,
			},
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "td-put-1"),
		).toMatchObject({ ok: true, savedAtMs: nowMs });

		// 3. put overflow (20 + 30 > 40 -> QUOTA_EXCEEDED)
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "td-put-quota",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(k2, { savedAtMs: nowMs + 1 }),
				bytes: overflowBytes,
				docRevision: 1,
			},
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "td-put-quota"),
		).toMatchObject({
			ok: false,
			action: "draftSync",
			errorCode: "QUOTA_EXCEEDED",
		});

		// 4. get
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "td-get-1",
			action: "draftSync",
			payload: { op: "get", docKey: k1 },
		});
		const getReply = await harness.waitForMessage(
			(m) => m.requestId === "td-get-1",
		);
		expect(getReply).toMatchObject({ ok: true });
		expect(Array.from(getReply.bytes as Uint8Array)).toEqual(
			Array.from(smallBytes),
		);

		// 5. list
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "td-list-1",
			action: "draftSync",
			payload: { op: "list", keyPrefix: "new:" },
		});
		const listReply = await harness.waitForMessage(
			(m) => m.requestId === "td-list-1",
		);
		expect(listReply).toMatchObject({ ok: true });
		expect(
			(listReply.records as TempRecoveryMetadata[]).map((r) => r.docKey),
		).toEqual([k1]);

		// 6. discard
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "td-discard-1",
			action: "draftSync",
			payload: { op: "discard", docKey: k1 },
		});
		expect(
			await harness.waitForMessage((m) => m.requestId === "td-discard-1"),
		).toMatchObject({ ok: true, discarded: true });

		// 7. purgeApp & purgeAccount
		const scope = await computeAccountScopeHash("desktop-draft-user");
		await adapter.draftStore.put(scope, APP_ID, makeDraftRecord(k1), smallBytes);
		expect(await adapter.purgeApp(scope, APP_ID)).toBe(1);
		await adapter.draftStore.put(scope, APP_ID, makeDraftRecord(k1), smallBytes);
		expect(await adapter.purgeAccount(scope)).toBe(1);

		expect(calledCmds).toEqual(
			expect.arrayContaining([
				"ext_bridge_draft_probe",
				"ext_bridge_draft_put",
				"ext_bridge_draft_get",
				"ext_bridge_draft_list",
				"ext_bridge_draft_discard",
				"ext_bridge_draft_purge_app",
				"ext_bridge_draft_purge_account",
			]),
		);
	});

	// -------------------------------------------------------------------------
	// Case 22: createDefaultExtBridgePlatformAdapter() Tauri vs Web selection
	// -------------------------------------------------------------------------
	it("22. createDefaultExtBridgePlatformAdapter selects Tauri two_phase adapter when __TAURI_INTERNALS__ is present and !isWebMode(), and stays on web fallback when absent", () => {
		// Absent -> web fallback ("unsupported")
		delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
		setWebAssetsModeForTests(false);
		const fallbackAdapter = createDefaultExtBridgePlatformAdapter();
		expect(fallbackAdapter.saveCommitMode).toBe("unsupported");

		// Present + !isWebMode() -> Tauri adapter ("two_phase")
		Object.defineProperty(window, "__TAURI_INTERNALS__", {
			value: {},
			configurable: true,
			writable: true,
		});
		setWebAssetsModeForTests(false);
		const tauriAdapter = createDefaultExtBridgePlatformAdapter();
		expect(tauriAdapter.saveCommitMode).toBe("two_phase");
		expect(typeof tauriAdapter.prepareTwoPhaseSave).toBe("function");

		// Present + isWebMode() === true -> stays on web fallback ("unsupported")
		setWebAssetsModeForTests(true);
		const webModeAdapter = createDefaultExtBridgePlatformAdapter();
		expect(webModeAdapter.saveCommitMode).toBe("unsupported");
	});
});

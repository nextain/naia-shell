// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebHttpAppStoreAdapter } from "../../lib/app-store-adapter";
import { saveConfig } from "../../lib/config";
import {
	EXT_BRIDGE_CHANNEL,
	type ExtBridgePlatformAdapter,
	type ExtBridgeSaveCopyCommitResult,
	type ExtBridgeTwoPhasePrepareResult,
	type TempRecoveryMetadata,
	computeAccountScopeHash,
	createDefaultExtBridgePlatformAdapter,
	createInMemoryExtBridgeDraftStore,
	purgeExtBridgeDraftsForApp,
	setExtBridgeDraftStoreForTests,
	sha256HexUtf8,
} from "../../lib/ext-bridge-adapter";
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
	// Case 7: draftSync.put QUOTA_EXCEEDED + LRU maxSnapshots + TTL expiry
	// -------------------------------------------------------------------------
	it("7. returns QUOTA_EXCEEDED on per-app quota overflow and enforces LRU maxSnapshots eviction & TTL expiry pruning", async () => {
		let nowMs = 1_700_000_000_000;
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

		// Put 1 (20 bytes)
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-put-1",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(k1, { savedAtMs: nowMs }),
				bytes: new Uint8Array(20).fill(1),
				docRevision: 1,
			},
		});
		expect(await harness.waitForMessage((m) => m.requestId === "q-put-1")).toMatchObject({ ok: true });

		// Put 2 (50 bytes -> 20 + 50 = 70 > 60 => QUOTA_EXCEEDED)
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-put-overflow",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(k2, { savedAtMs: nowMs + 10 }),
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

		// Put 2 (20 bytes) and Put 3 (20 bytes) -> within 60 quota, triggers LRU eviction of k1 (maxSnapshots=2)
		nowMs += 1_000;
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-put-2",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(k2, { savedAtMs: nowMs }),
				bytes: new Uint8Array(20).fill(2),
				docRevision: 1,
			},
		});
		expect(await harness.waitForMessage((m) => m.requestId === "q-put-2")).toMatchObject({ ok: true });

		nowMs += 1_000;
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-put-3",
			action: "draftSync",
			payload: {
				op: "put",
				record: makeDraftRecord(k3, { savedAtMs: nowMs }),
				bytes: new Uint8Array(20).fill(3),
				docRevision: 1,
			},
		});
		expect(await harness.waitForMessage((m) => m.requestId === "q-put-3")).toMatchObject({ ok: true });

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-list-lru",
			action: "draftSync",
			payload: { op: "list" },
		});
		const lruList = await harness.waitForMessage((m) => m.requestId === "q-list-lru");
		expect((lruList.records as TempRecoveryMetadata[]).map((r) => r.docKey)).toEqual([
			k3,
			k2,
		]);

		// Advance clock past 7-day TTL -> list & get prune expired entries
		nowMs += 8 * 24 * 60 * 60 * 1000;
		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-get-expired",
			action: "draftSync",
			payload: { op: "get", docKey: k3 },
		});
		const expiredGet = await harness.waitForMessage((m) => m.requestId === "q-get-expired");
		expect(expiredGet).toMatchObject({ ok: true, record: null });

		harness.dispatchFromFrame({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "q-list-expired",
			action: "draftSync",
			payload: { op: "list" },
		});
		const expiredList = await harness.waitForMessage((m) => m.requestId === "q-list-expired");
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
});

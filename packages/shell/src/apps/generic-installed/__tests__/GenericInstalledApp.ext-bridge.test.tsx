// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NaiaContextBridge } from "../../../lib/app-registry";
import {
	type PlatformAppStoreAdapter,
	setPlatformAppStoreAdapterForTests,
} from "../../../lib/app-store-adapter";
import {
	EXT_BRIDGE_CHANNEL,
	type ExtBridgeDraftStore,
	type TempRecoveryMetadata,
	computeAccountScopeHash,
	createInMemoryExtBridgeDraftStore,
	setExtBridgeDraftStoreForTests,
} from "../../../lib/ext-bridge-adapter";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import {
	WEB_REMOTE_KEY_STORAGE_KEY,
	WEB_REMOTE_USER_ID_STORAGE_KEY,
} from "../../../lib/web-runtime/web-auth";
import { createGenericInstalledApp } from "../GenericInstalledApp";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(() => Promise.resolve()),
	convertFileSrc: (path: string) =>
		`asset://localhost/${encodeURIComponent(path)}`,
}));

const BASE_SHA = "a".repeat(64);
const SNAP_SHA = "b".repeat(64);
const DOC_KEY = "new:11111111-2222-4333-8444-555555555555";

function makeZipBytes(payload = "slice5b-draft"): Uint8Array {
	const encoded = new TextEncoder().encode(payload);
	const out = new Uint8Array(4 + encoded.byteLength);
	out.set([0x50, 0x4b, 0x03, 0x04], 0);
	out.set(encoded, 4);
	return out;
}

function makeDraftRecord(
	docKey = DOC_KEY,
	overrides: Partial<TempRecoveryMetadata> = {},
): TempRecoveryMetadata {
	return {
		docKey,
		fileName: "notes.docx",
		format: "docx",
		source: "new",
		sourcePath: null,
		baseSha256: BASE_SHA,
		snapshotSha256: SNAP_SHA,
		docRevision: 1,
		savedAtMs: Date.now(),
		activePage: 1,
		byteLength: 17,
		...overrides,
	};
}

function makeAdapter(
	overrides: Partial<PlatformAppStoreAdapter> = {},
): PlatformAppStoreAdapter {
	return {
		kind: "web-http",
		listCatalog: vi.fn(async () => []),
		listEntitlements: vi.fn(async () => []),
		listInstalledManifests: vi.fn(async () => []),
		checkEntitlement: vi.fn(async () => true),
		verifyAppTrust: vi.fn(async () => true),
		purchaseApp: vi.fn(async () => {}),
		installApp: vi.fn(async () => {}),
		uninstallApp: vi.fn(async () => {}),
		openStoreSurface: vi.fn(async () => {}),
		resolveFrameSrc: (url) => url,
		...overrides,
	};
}

interface PostedRecord {
	data: Record<string, unknown>;
	targetOrigin: string;
}

function spyChildPostMessage(iframe: HTMLIFrameElement) {
	const childWindow = iframe.contentWindow;
	if (!childWindow) {
		throw new Error("Expected iframe.contentWindow to be present");
	}
	const posted: PostedRecord[] = [];
	const spy = vi
		.spyOn(childWindow, "postMessage")
		.mockImplementation(
			(data: unknown, targetOriginOrOptions?: string | WindowPostMessageOptions) => {
				const targetOrigin =
					typeof targetOriginOrOptions === "string"
						? targetOriginOrOptions
						: String(targetOriginOrOptions?.targetOrigin ?? "");
				posted.push({
					data: (data ?? {}) as Record<string, unknown>,
					targetOrigin,
				});
			},
		);

	const dispatch = (data: Record<string, unknown>, origin = "null") => {
		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: childWindow,
					origin,
					data,
				}),
			);
		});
	};

	const findReply = (requestId: string): PostedRecord | undefined =>
		posted.find(
			(entry) =>
				entry.data.channel === EXT_BRIDGE_CHANNEL &&
				entry.data.requestId === requestId,
		);

	return { childWindow, posted, spy, dispatch, findReply };
}

describe("GenericInstalledApp real installExtBridgeHost integration", () => {
	let draftStore: ExtBridgeDraftStore;

	beforeEach(() => {
		localStorage.clear();
		setWebAssetsModeForTests(true);
		draftStore = createInMemoryExtBridgeDraftStore();
		setExtBridgeDraftStoreForTests(draftStore);
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		setExtBridgeDraftStoreForTests(null);
		setPlatformAppStoreAdapterForTests(null);
		setWebAssetsModeForTests(null);
		vi.restoreAllMocks();
	});

	it("handles real draftSync lifecycle and returns UNSUPPORTED_HOST for openFile/saveCopy/shareFile in web opaque sandbox", async () => {
		setPlatformAppStoreAdapterForTests(makeAdapter());
		const App = createGenericInstalledApp(
			"https://naia.land/hosted-apps/naia-word/index.html",
			[],
			"land.naia.word",
			["files.pick", "downloads"],
		);
		render(<App naia={{} as NaiaContextBridge} />);
		const iframe = (await screen.findByTitle("App")) as HTMLIFrameElement;
		expect(iframe.getAttribute("sandbox")).toBe(
			"allow-scripts allow-forms allow-downloads allow-popups",
		);

		const { dispatch, findReply } = spyChildPostMessage(iframe);
		const bytes = makeZipBytes("hello-word");
		const record = makeDraftRecord(DOC_KEY, { byteLength: bytes.byteLength });

		// 1. draftSync.probe
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-probe",
			action: "draftSync",
			payload: { op: "probe" },
		});
		await waitFor(() => expect(findReply("req-probe")).toBeDefined());
		expect(findReply("req-probe")?.targetOrigin).toBe("*");
		expect(findReply("req-probe")?.data).toMatchObject({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-probe",
			action: "draftSync",
			ok: true,
			available: true,
			maxBytesPerSnapshot: 26_214_400,
			maxSnapshots: 5,
			ttlDays: 7,
		});

		// 2. draftSync.put
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-put",
			action: "draftSync",
			payload: { op: "put", docRevision: 1, record, bytes },
		});
		await waitFor(() => expect(findReply("req-put")).toBeDefined());
		expect(findReply("req-put")?.targetOrigin).toBe("*");
		expect(findReply("req-put")?.data).toMatchObject({
			ok: true,
			savedAtMs: expect.any(Number),
		});

		// 3. draftSync.get
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-get",
			action: "draftSync",
			payload: { op: "get", docKey: DOC_KEY },
		});
		await waitFor(() => expect(findReply("req-get")).toBeDefined());
		const getReply = findReply("req-get")?.data;
		expect(getReply).toMatchObject({
			ok: true,
			record: expect.objectContaining({
				docKey: DOC_KEY,
				docRevision: 1,
				fileName: "notes.docx",
			}),
		});
		const returnedBytes = getReply?.bytes as Uint8Array | undefined;
		expect(returnedBytes).toBeInstanceOf(Uint8Array);
		expect(Array.from(returnedBytes ?? [])).toEqual(Array.from(bytes));

		// 4. draftSync.list
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-list",
			action: "draftSync",
			payload: { op: "list", keyPrefix: "new:" },
		});
		await waitFor(() => expect(findReply("req-list")).toBeDefined());
		expect(findReply("req-list")?.data).toMatchObject({
			ok: true,
			records: [expect.objectContaining({ docKey: DOC_KEY })],
		});

		// 5. draftSync.discard
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-discard",
			action: "draftSync",
			payload: { op: "discard", docKey: DOC_KEY },
		});
		await waitFor(() => expect(findReply("req-discard")).toBeDefined());
		expect(findReply("req-discard")?.data).toMatchObject({
			ok: true,
			discarded: true,
		});

		// 6. openFile / saveCopy / shareFile gracefully return UNSUPPORTED_HOST on web
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-open",
			action: "openFile",
			payload: { accept: [".docx"] },
		});
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-save",
			action: "saveCopy",
			payload: {
				fileName: "notes.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes,
			},
		});
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-share",
			action: "shareFile",
			payload: {
				fileName: "notes.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytes,
			},
		});

		await waitFor(() => {
			expect(findReply("req-open")).toBeDefined();
			expect(findReply("req-save")).toBeDefined();
			expect(findReply("req-share")).toBeDefined();
		});
		for (const reqId of ["req-open", "req-save", "req-share"]) {
			expect(findReply(reqId)?.targetOrigin).toBe("*");
			expect(findReply(reqId)?.data).toMatchObject({
				ok: false,
				errorCode: "UNSUPPORTED_HOST",
			});
		}
	});

	it("denies draftSync.probe and openFile with PERMISSION_DENIED when app lacks required permissions", async () => {
		setPlatformAppStoreAdapterForTests(makeAdapter());
		const App = createGenericInstalledApp(
			"https://naia.land/hosted-apps/cafelua-tarot/index.html",
			[],
			"land.naia.cafelua-tarot",
			["speech", "locale"],
		);
		render(<App naia={{} as NaiaContextBridge} />);
		const iframe = (await screen.findByTitle("App")) as HTMLIFrameElement;
		const { dispatch, findReply } = spyChildPostMessage(iframe);

		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-denied-probe",
			action: "draftSync",
			payload: { op: "probe" },
		});
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "req-denied-open",
			action: "openFile",
			payload: { accept: [".docx"] },
		});

		await waitFor(() => {
			expect(findReply("req-denied-probe")).toBeDefined();
			expect(findReply("req-denied-open")).toBeDefined();
		});
		expect(findReply("req-denied-probe")?.data).toMatchObject({
			ok: false,
			errorCode: "PERMISSION_DENIED",
		});
		expect(findReply("req-denied-open")?.data).toMatchObject({
			ok: false,
			errorCode: "PERMISSION_DENIED",
		});
	});

	it("enforces paidArtifactOnly account binding, fails closed when unauthenticated or switched, and purges outgoing drafts", async () => {
		// Case A: Authenticated user matches verified paidState.accountId
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "acct-alice");
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-token-alice");

		const loadPaidAppArtifact = vi.fn(async () => ({
			appId: "land.naia.llm-atlas",
			version: "0.2.0",
			html: "<!doctype html><html><body>Atlas</body></html>",
			permissions: ["storage", "locale"],
			tools: [],
		}));
		setPlatformAppStoreAdapterForTests(makeAdapter({ loadPaidAppArtifact }));

		const App = createGenericInstalledApp(
			undefined,
			[],
			"land.naia.llm-atlas",
			["storage", "locale"],
			{ paidArtifactOnly: true },
		);
		const firstRender = render(<App naia={{} as NaiaContextBridge} />);
		const iframe = (await screen.findByTitle("App")) as HTMLIFrameElement;
		const { dispatch, findReply } = spyChildPostMessage(iframe);
		const bytes = makeZipBytes("alice-paid-draft");
		const record = makeDraftRecord(DOC_KEY, { byteLength: bytes.byteLength });

		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "paid-probe-1",
			action: "draftSync",
			payload: { op: "probe" },
		});
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "paid-put-1",
			action: "draftSync",
			payload: { op: "put", docRevision: 1, record, bytes },
		});
		await waitFor(() => {
			expect(findReply("paid-probe-1")).toBeDefined();
			expect(findReply("paid-put-1")).toBeDefined();
		});
		expect(findReply("paid-probe-1")?.data).toMatchObject({ ok: true });
		expect(findReply("paid-put-1")?.data).toMatchObject({ ok: true });

		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "paid-get-1",
			action: "draftSync",
			payload: { op: "get", docKey: DOC_KEY },
		});
		await waitFor(() => expect(findReply("paid-get-1")).toBeDefined());
		expect(findReply("paid-get-1")?.data).toMatchObject({
			ok: true,
			record: expect.objectContaining({ docKey: DOC_KEY }),
		});

		const aliceScopeHash = await computeAccountScopeHash("acct-alice");
		expect(
			(await draftStore.list(aliceScopeHash, "land.naia.llm-atlas")).records,
		).toHaveLength(1);

		// Switch live user in localStorage (without firing auth event yet so iframe stays mounted to verify host check + purge)
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "acct-bob");
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "gw-token-bob");

		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "paid-probe-switched",
			action: "draftSync",
			payload: { op: "probe" },
		});
		await waitFor(() =>
			expect(findReply("paid-probe-switched")).toBeDefined(),
		);
		expect(findReply("paid-probe-switched")?.data).toMatchObject({
			ok: false,
			errorCode: "PERMISSION_DENIED",
		});

		// Outgoing account's drafts must have been purged automatically
		await waitFor(async () => {
			const remaining = await draftStore.list(
				aliceScopeHash,
				"land.naia.llm-atlas",
			);
			expect(remaining.records).toHaveLength(0);
		});

		firstRender.unmount();

		// Case B: Unauthenticated (localStorage empty) paidArtifactOnly app fails closed with PERMISSION_DENIED
		localStorage.clear();
		const AppUnauth = createGenericInstalledApp(
			undefined,
			[],
			"land.naia.llm-atlas",
			["storage", "locale"],
			{ paidArtifactOnly: true },
		);
		render(<AppUnauth naia={{} as NaiaContextBridge} />);
		const unauthIframe = (await screen.findByTitle("App")) as HTMLIFrameElement;
		const unauthBridge = spyChildPostMessage(unauthIframe);

		unauthBridge.dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "paid-probe-unauth",
			action: "draftSync",
			payload: { op: "probe" },
		});
		await waitFor(() =>
			expect(unauthBridge.findReply("paid-probe-unauth")).toBeDefined(),
		);
		expect(unauthBridge.findReply("paid-probe-unauth")?.data).toMatchObject({
			ok: false,
			errorCode: "PERMISSION_DENIED",
		});
	});

	it("disposes installExtBridgeHost cleanly on unmount with 0 postMessage replies afterward", async () => {
		setPlatformAppStoreAdapterForTests(makeAdapter());
		const App = createGenericInstalledApp(
			"https://naia.land/hosted-apps/naia-word/index.html",
			[],
			"land.naia.word",
			["files.pick", "downloads"],
		);
		const view = render(<App naia={{} as NaiaContextBridge} />);
		const iframe = (await screen.findByTitle("App")) as HTMLIFrameElement;
		const { childWindow, spy, dispatch, findReply } =
			spyChildPostMessage(iframe);

		// Confirm live before unmount
		dispatch({
			channel: EXT_BRIDGE_CHANNEL,
			requestId: "before-unmount",
			action: "draftSync",
			payload: { op: "probe" },
		});
		await waitFor(() => expect(findReply("before-unmount")).toBeDefined());
		expect(findReply("before-unmount")?.data).toMatchObject({ ok: true });

		spy.mockClear();
		view.unmount();

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					source: childWindow,
					origin: "null",
					data: {
						channel: EXT_BRIDGE_CHANNEL,
						requestId: "after-unmount",
						action: "draftSync",
						payload: { op: "probe" },
					},
				}),
			);
		});

		await new Promise((r) => setTimeout(r, 30));
		expect(spy).not.toHaveBeenCalled();
	});
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NAIA_WORD_APP_ID,
	RHWP_MAX_FILE_BYTES,
	RHWP_OPEN_FILE_EVENT,
	type PendingRhwpFilePayload,
} from "../../apps/workspace/WebOfficePreview";
import { useAppStore } from "../../stores/app";
import {
	APP_LAUNCHER_APP_ID,
	SAFE_BUILTIN_LAUNCH_IDS,
	SKILL_OPEN_APP,
	executeOpenAppSkill,
	isLaunchableAppDescriptor,
	normalizeWorkspaceFilePath,
	validateWorkspaceRelativePath,
} from "../app-launcher-skill";
import type { AppDescriptor, NaiaTool } from "../app-registry";
import { createMemoryWebFs, setWebFsForTests } from "../web-runtime/web-fs";

const DummyCenter = () => null;

const WORD_TOOLS: NaiaTool[] = [
	{
		name: "skill_word_get_outline",
		description: "Read document outline",
		parameters: { type: "object", properties: {} },
		tier: 0,
	},
	{
		name: "skill_word_replace_text",
		description: "Replace text in the active document",
		parameters: {
			type: "object",
			properties: {
				targetText: { type: "string" },
				replacementText: { type: "string" },
			},
			required: ["targetText", "replacementText"],
		},
		tier: 1,
	},
];

function makeApp(overrides: Partial<AppDescriptor> & { id: string }): AppDescriptor {
	return {
		name: overrides.id,
		center: DummyCenter,
		...overrides,
	};
}

describe("app-launcher-skill (skill_open_app)", () => {
	beforeEach(() => {
		useAppStore.getState().setActiveApp(null);
		delete window.__NAIA_PENDING_RHWP_FILE__;
	});

	afterEach(() => {
		useAppStore.getState().setActiveApp(null);
		delete window.__NAIA_PENDING_RHWP_FILE__;
		setWebFsForTests(null);
		vi.restoreAllMocks();
	});

	it("exports stable host app id and tool schema", () => {
		expect(APP_LAUNCHER_APP_ID).toBe("app-launcher");
		expect(SKILL_OPEN_APP.name).toBe("skill_open_app");
		expect(SKILL_OPEN_APP.parameters?.required).toEqual(["appId"]);
		expect(SAFE_BUILTIN_LAUNCH_IDS.has("workspace")).toBe(true);
		expect(SAFE_BUILTIN_LAUNCH_IDS.has("land.naia.slides")).toBe(true);
		expect(SAFE_BUILTIN_LAUNCH_IDS.has("settings")).toBe(false);
	});

	it("enforces allowlist: allows verified installed apps and safe built-ins only", () => {
		expect(
			isLaunchableAppDescriptor(
				makeApp({
					id: NAIA_WORD_APP_ID,
					source: "installed",
					storeSignatureVerified: true,
				}),
			),
		).toBe(true);
		expect(
			isLaunchableAppDescriptor(
				makeApp({ id: "workspace", source: "code" }),
			),
		).toBe(true);
		expect(
			isLaunchableAppDescriptor(
				makeApp({ id: "land.naia.slides", source: "code" }),
			),
		).toBe(true);
		expect(
			isLaunchableAppDescriptor(
				makeApp({ id: "settings", source: "code" }),
			),
		).toBe(false);
		expect(
			isLaunchableAppDescriptor(
				makeApp({
					id: "land.naia.unverified",
					source: "installed",
					storeSignatureVerified: false,
				}),
			),
		).toBe(false);
		expect(
			isLaunchableAppDescriptor(
				makeApp({
					id: "land.naia.revoked",
					source: "installed",
				}),
			),
		).toBe(false);
	});

	it("rejects settings, unverified apps, and unknown IDs with availableApps", async () => {
		const apps: AppDescriptor[] = [
			makeApp({ id: "settings", source: "code" }),
			makeApp({ id: "workspace", source: "code" }),
			makeApp({
				id: NAIA_WORD_APP_ID,
				source: "installed",
				storeSignatureVerified: true,
			}),
			makeApp({
				id: "land.naia.unverified",
				source: "installed",
				storeSignatureVerified: false,
			}),
		];

		for (const appId of ["settings", "land.naia.unverified", "land.naia.unknown", ""]) {
			const res = JSON.parse(
				await executeOpenAppSkill({ appId }, { listApps: () => apps }),
			) as { ok: boolean; error: string; availableApps?: string[] };
			expect(res.ok).toBe(false);
			expect(res.error).toBeTruthy();
			expect(res.availableApps).toEqual(["workspace", NAIA_WORD_APP_ID]);
		}
	});

	it("rejects path traversal, leading slash, backslash, and null byte in filePath", async () => {
		expect(validateWorkspaceRelativePath("docs/memo.hwpx")).toBeNull();
		expect(validateWorkspaceRelativePath("../secret.docx")).not.toBeNull();
		expect(validateWorkspaceRelativePath("docs/../secret.docx")).not.toBeNull();
		expect(validateWorkspaceRelativePath("/etc/passwd.docx")).not.toBeNull();
		expect(validateWorkspaceRelativePath("docs\\memo.docx")).not.toBeNull();
		expect(validateWorkspaceRelativePath("docs/memo.docx\0.txt")).not.toBeNull();
		expect(validateWorkspaceRelativePath("C:/memo.docx")).not.toBeNull();

		const wordApp = makeApp({
			id: NAIA_WORD_APP_ID,
			source: "installed",
			storeSignatureVerified: true,
			tools: WORD_TOOLS,
		});
		const setActiveApp = vi.fn();

		for (const badPath of [
			"../escape.hwpx",
			"/abs/path.docx",
			"sub\\win.hwp",
			"bad\0.docx",
			"docs/report.pdf",
		]) {
			const res = JSON.parse(
				await executeOpenAppSkill(
					{ appId: NAIA_WORD_APP_ID, filePath: badPath },
					{ listApps: () => [wordApp], setActiveApp },
				),
			) as { ok: boolean; error: string };
			expect(res.ok).toBe(false);
			expect(res.error).toBeTruthy();
		}
		expect(setActiveApp).not.toHaveBeenCalled();
	});

	it("activates app, awaits sendAppSkills ack and iframe bridge readiness", async () => {
		const wordApp = makeApp({
			id: NAIA_WORD_APP_ID,
			source: "installed",
			storeSignatureVerified: true,
			htmlEntry: "https://dev.naia.land/hosted-apps/naia-word/index.html",
			tools: WORD_TOOLS,
		});
		const callOrder: string[] = [];
		const setActiveApp = vi.fn((id: string) => {
			callOrder.push(`setActiveApp:${id}`);
			useAppStore.getState().setActiveApp(id);
		});
		const sendAppSkills = vi.fn(
			async (
				id: string,
				tools: NaiaTool[],
				opts?: { awaitAck?: boolean; timeoutMs?: number },
			) => {
				callOrder.push(`sendAppSkills:${id}:${tools.length}:${opts?.awaitAck}`);
				return true;
			},
		);
		const waitForBridge = vi.fn(async (id: string, timeoutMs: number) => {
			callOrder.push(`waitForBridge:${id}:${timeoutMs}`);
			return {};
		});

		const res = JSON.parse(
			await executeOpenAppSkill(
				{ appId: NAIA_WORD_APP_ID },
				{
					listApps: () => [wordApp],
					setActiveApp,
					sendAppSkills,
					waitForBridge,
					bridgeTimeoutMs: 250,
				},
			),
		) as {
			ok: boolean;
			appId: string;
			active: boolean;
			toolsRegistered: string[];
		};

		expect(res).toEqual({
			ok: true,
			appId: NAIA_WORD_APP_ID,
			active: true,
			toolsRegistered: ["skill_word_get_outline", "skill_word_replace_text"],
		});
		expect(useAppStore.getState().activeApp).toBe(NAIA_WORD_APP_ID);
		expect(callOrder).toEqual([
			`setActiveApp:${NAIA_WORD_APP_ID}`,
			`sendAppSkills:${NAIA_WORD_APP_ID}:2:true`,
			`waitForBridge:${NAIA_WORD_APP_ID}:250`,
		]);
	});

	it("queues workspace file via RHWP_OPEN_FILE_EVENT for land.naia.word", async () => {
		const wordApp = makeApp({
			id: NAIA_WORD_APP_ID,
			source: "installed",
			storeSignatureVerified: true,
			tools: WORD_TOOLS,
		});
		const sampleBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
		const dispatched: PendingRhwpFilePayload[] = [];
		const listener = (event: Event) => {
			const detail = (event as CustomEvent<PendingRhwpFilePayload>).detail;
			if (detail) dispatched.push(detail);
		};
		window.addEventListener(RHWP_OPEN_FILE_EVENT, listener);

		try {
			const res = JSON.parse(
				await executeOpenAppSkill(
					{ appId: NAIA_WORD_APP_ID, filePath: "docs/sample.hwpx" },
					{
						listApps: () => [wordApp],
						readWorkspaceFile: async () => new Blob([sampleBytes]),
						sendAppSkills: async () => true,
					},
				),
			) as {
				ok: boolean;
				appId: string;
				active: boolean;
				toolsRegistered: string[];
				fileQueued?: string;
			};

			expect(res).toEqual({
				ok: true,
				appId: NAIA_WORD_APP_ID,
				active: true,
				toolsRegistered: ["skill_word_get_outline", "skill_word_replace_text"],
				fileQueued: "docs/sample.hwpx",
			});
			expect(dispatched).toHaveLength(1);
			expect(dispatched[0]).toMatchObject({
				path: "docs/sample.hwpx",
				name: "sample.hwpx",
				mime: "application/vnd.hancom.hwpx",
				targetAppId: NAIA_WORD_APP_ID,
			});
			expect(Array.from(dispatched[0].bytes)).toEqual(Array.from(sampleBytes));
			expect(window.__NAIA_PENDING_RHWP_FILE__?.path).toBe("docs/sample.hwpx");
		} finally {
			window.removeEventListener(RHWP_OPEN_FILE_EVENT, listener);
		}
	});

	it("returns graceful error when workspace file is missing, empty, or exceeds 25 MiB", async () => {
		const wordApp = makeApp({
			id: NAIA_WORD_APP_ID,
			source: "installed",
			storeSignatureVerified: true,
		});

		const missingRes = JSON.parse(
			await executeOpenAppSkill(
				{ appId: NAIA_WORD_APP_ID, filePath: "docs/missing.docx" },
				{
					listApps: () => [wordApp],
					readWorkspaceFile: async () => {
						throw new Error("not_found");
					},
				},
			),
		) as { ok: boolean; error: string };
		expect(missingRes.ok).toBe(false);
		expect(missingRes.error).toContain("not_found");

		const emptyRes = JSON.parse(
			await executeOpenAppSkill(
				{ appId: NAIA_WORD_APP_ID, filePath: "docs/empty.docx" },
				{
					listApps: () => [wordApp],
					readWorkspaceFile: async () => new Blob([]),
				},
			),
		) as { ok: boolean; error: string };
		expect(emptyRes.ok).toBe(false);
		expect(emptyRes.error).toContain("empty");

		const oversizedBlob = {
			type: "application/vnd.hancom.hwpx",
			arrayBuffer: async () => new ArrayBuffer(RHWP_MAX_FILE_BYTES + 1),
		} as unknown as Blob;
		const bigRes = JSON.parse(
			await executeOpenAppSkill(
				{ appId: NAIA_WORD_APP_ID, filePath: "docs/huge.hwpx" },
				{
					listApps: () => [wordApp],
					readWorkspaceFile: async () => oversizedBlob,
				},
			),
		) as { ok: boolean; error: string };
		expect(bigRes.ok).toBe(false);
		expect(bigRes.error).toContain("25 MiB");
	});

	it("real OPFS contract: prefixes relative path with opfs://naia-adk/ for getWebWorkspaceFile and rejects spoofed/traversal paths", async () => {
		const fs = createMemoryWebFs();
		const hwpxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xaa]);
		await fs.writeBytes("naia-adk/docs/sample.hwpx", hwpxBytes);
		setWebFsForTests(fs);

		const wordApp = makeApp({
			id: NAIA_WORD_APP_ID,
			source: "installed",
			storeSignatureVerified: true,
			tools: WORD_TOOLS,
		});

		// Relative path -> prefixed to opfs://naia-adk/docs/sample.hwpx and read via REAL getWebWorkspaceFile
		const relRes = JSON.parse(
			await executeOpenAppSkill(
				{ appId: NAIA_WORD_APP_ID, filePath: "docs/sample.hwpx" },
				{
					listApps: () => [wordApp],
					sendAppSkills: async () => true,
				},
			),
		) as { ok: boolean; fileQueued?: string; error?: string };
		expect(relRes.ok).toBe(true);
		expect(relRes.fileQueued).toBe("docs/sample.hwpx");
		expect(Array.from(window.__NAIA_PENDING_RHWP_FILE__?.bytes ?? [])).toEqual(
			Array.from(hwpxBytes),
		);

		// Exact opfs://naia-adk/ prefix -> safely stripped, re-validated, and read via REAL getWebWorkspaceFile
		delete window.__NAIA_PENDING_RHWP_FILE__;
		const prefixedRes = JSON.parse(
			await executeOpenAppSkill(
				{
					appId: NAIA_WORD_APP_ID,
					filePath: "opfs://naia-adk/docs/sample.hwpx",
				},
				{
					listApps: () => [wordApp],
					sendAppSkills: async () => true,
				},
			),
		) as { ok: boolean; fileQueued?: string };
		expect(prefixedRes.ok).toBe(true);
		expect(prefixedRes.fileQueued).toBe("docs/sample.hwpx");

		// Reject other schemes, traversal, and bypass attempts after stripping prefix
		for (const bad of [
			"opfs://evil/a.hwpx",
			"../secret.hwpx",
			"opfs://naia-adk/../secret.hwpx",
			"opfs://naia-adk/http://evil/a.hwpx",
			"opfs://naia-adk//docs/sample.hwpx",
			"opfs://naia-adk/",
			"http://evil.example/a.hwpx",
			"file:///etc/passwd.hwpx",
		]) {
			expect(normalizeWorkspaceFilePath(bad).ok).toBe(false);
			const rejected = JSON.parse(
				await executeOpenAppSkill(
					{ appId: NAIA_WORD_APP_ID, filePath: bad },
					{
						listApps: () => [wordApp],
						sendAppSkills: async () => true,
					},
				),
			) as { ok: boolean; error?: string };
			expect(rejected.ok).toBe(false);
			expect(rejected.error).toBeTruthy();
		}
	});

	it("returns ok: false with bridgeReady: false when sendAppSkills fails or times out", async () => {
		const wordApp = makeApp({
			id: NAIA_WORD_APP_ID,
			source: "installed",
			storeSignatureVerified: true,
			htmlEntry: "https://dev.naia.land/hosted-apps/naia-word/index.html",
			tools: WORD_TOOLS,
		});
		const waitForBridge = vi.fn(async () => ({}));

		const res = JSON.parse(
			await executeOpenAppSkill(
				{ appId: NAIA_WORD_APP_ID },
				{
					listApps: () => [wordApp],
					sendAppSkills: async () => false,
					waitForBridge,
				},
			),
		) as {
			ok: boolean;
			appId: string;
			active: boolean;
			toolsRegistered: string[];
			bridgeReady: boolean;
			error?: string;
		};

		expect(res.ok).toBe(false);
		expect(res.appId).toBe(NAIA_WORD_APP_ID);
		expect(res.active).toBe(true);
		expect(res.toolsRegistered).toEqual([]);
		expect(res.bridgeReady).toBe(false);
		expect(res.error).toContain("Failed to register tools");
		expect(waitForBridge).not.toHaveBeenCalled();
	});

	it("returns ok: false with bridgeReady: false when iframe waitForBridge returns null", async () => {
		const wordApp = makeApp({
			id: NAIA_WORD_APP_ID,
			source: "installed",
			storeSignatureVerified: true,
			htmlEntry: "https://dev.naia.land/hosted-apps/naia-word/index.html",
			tools: WORD_TOOLS,
		});

		const res = JSON.parse(
			await executeOpenAppSkill(
				{ appId: NAIA_WORD_APP_ID },
				{
					listApps: () => [wordApp],
					sendAppSkills: async () => true,
					waitForBridge: async () => null,
					bridgeTimeoutMs: 120,
				},
			),
		) as {
			ok: boolean;
			appId: string;
			active: boolean;
			toolsRegistered: string[];
			bridgeReady: boolean;
			error?: string;
		};

		expect(res.ok).toBe(false);
		expect(res.appId).toBe(NAIA_WORD_APP_ID);
		expect(res.active).toBe(true);
		expect(res.toolsRegistered).toEqual([
			"skill_word_get_outline",
			"skill_word_replace_text",
		]);
		expect(res.bridgeReady).toBe(false);
		expect(res.error).toContain("120ms");
	});
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withWebConfigLock } from "../../adk-store";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: async (cmd: string, args?: unknown) => {
		const { routeCommand } = await import("../router");
		return routeCommand(cmd, args);
	},
}));
import { type AppConfig, loadConfig, saveConfig } from "../../config";
import {
	clearLocalBridgeToken,
	createLocalBridgeAgent,
	getLocalBridgeTargetKey,
	injectLocalOpenAiSystemPrompt,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";
import { createLocalBridgeWebFs } from "../local-bridge-fs";
import {
	applyMasterPersonaToConfig,
	MasterStateLocalCache,
	pullAndApplyMasterPersonaSettings,
	pushMasterBrainRouting,
	pushMasterPersonaSettings,
} from "../master-bridge-sync";
import { isWebMode, setWebAssetsModeForTests } from "../web-assets";
import {
	setLocalBridgeWebFs,
	type WebFs,
} from "../web-fs";
import {
	importWebSettingsAsset,
	listWebBackgroundPaths,
	listWebVrmPaths,
	removeWebSettingsAsset,
	WEB_SETTINGS_BACKGROUND_DIR,
	WEB_SETTINGS_VRM_DIR,
} from "../web-settings-assets";
import { getWebWorkspaceFile } from "../web-workspace-files";
import { WEB_ADK_OPFS_DIR, WEB_ADK_PATH } from "../web-adk-path";

function createMemoryWebFs(): WebFs & { files: Map<string, Uint8Array> } {
	const files = new Map<string, Uint8Array>();
	const dirs = new Set<string>();
	return {
		files,
		async readText(path: string) {
			const bytes = files.get(path);
			return bytes ? new TextDecoder().decode(bytes) : null;
		},
		async readBytes(path: string) {
			const bytes = files.get(path);
			return bytes ? new Uint8Array(bytes) : null;
		},
		async writeBytes(path: string, data: string | Uint8Array) {
			const bytes =
				typeof data === "string"
					? new TextEncoder().encode(data)
					: new Uint8Array(data);
			files.set(path, bytes);
		},
		async exists(path: string) {
			return files.has(path) || dirs.has(path);
		},
		async ensureDir(path: string) {
			dirs.add(path);
		},
		async listEntries(path: string) {
			const prefix = path.endsWith("/") ? path : `${path}/`;
			const names = new Set<string>();
			for (const key of files.keys()) {
				if (!key.startsWith(prefix)) continue;
				const rest = key.slice(prefix.length);
				const seg = rest.split("/")[0];
				if (seg) names.add(seg);
			}
			return Array.from(names);
		},
		async listItems(path: string) {
			const prefix = path.endsWith("/") ? path : `${path}/`;
			const out: Array<{ name: string; kind: "file" | "directory" }> = [];
			const seen = new Set<string>();
			for (const key of files.keys()) {
				if (!key.startsWith(prefix)) continue;
				const rest = key.slice(prefix.length);
				const slash = rest.indexOf("/");
				const name = slash >= 0 ? rest.slice(0, slash) : rest;
				if (!name || seen.has(name)) continue;
				seen.add(name);
				out.push({ name, kind: slash >= 0 ? "directory" : "file" });
			}
			return out;
		},
		async removeFile(path: string) {
			files.delete(path);
		},
		async removeDir(path: string) {
			dirs.delete(path);
		},
	};
}

function makeBaseConfig(overrides?: Partial<AppConfig>): AppConfig {
	return {
		provider: "nextain",
		model: "gpt-5.4",
		apiKey: "sk-secret-local-only-1234567890",
		agentName: "나이아",
		userName: "사용자",
		honorific: "님",
		speechStyle: "casual",
		persona: "기본 페르소나",
		personaDisabled: false,
		uiPreferences: {
			b2cPersonaUpdatedAt: 1000,
		},
		...overrides,
	};
}

function makeMinimalVrmFile(name = "avatar.vrm"): File {
	// Valid GLB header: "glTF" (0x46546c67), version 2, length 20
	const buf = new Uint8Array(20);
	const view = new DataView(buf.buffer);
	view.setUint32(0, 0x46546c67, true);
	view.setUint32(4, 2, true);
	view.setUint32(8, 20, true);
	return new File([buf], name, { type: "model/gltf-binary" });
}

describe("Wave 2B: Master Bridge Persona Sync", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		setLocalBridgeWebFs(null);
		setLocalBridgeToken("tok-wave2b", false);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "codex",
			model: "gpt-5.4",
			reasoningEffort: "high",
			persistToken: false,
			transportMode: "http",
			bridgeId: "br-wave2b",
		});
	});

	afterEach(() => {
		setLocalBridgeWebFs(null);
		clearLocalBridgeToken();
		vi.restoreAllMocks();
	});

	it("pushes personaSync while preserving existing brain routing and vice versa", async () => {
		let serverRev = 3;
		let serverSettings: Record<string, unknown> = {
			bridgeAdapter: "codex",
			bridgeModel: "gpt-5.4",
			bridgeReasoningEffort: "high",
			bridgeRoutingUpdatedAt: 1796500000000,
		};

		const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/v1/master-state/snapshot")) {
				return new Response(
					JSON.stringify({
						protocolVersion: 1,
						schemaVersion: 1,
						bridgeId: "br-wave2b",
						masterEpoch: 1,
						stateRev: serverRev,
						unchanged: false,
						data: { settings: serverSettings },
						updatedAt: "2026-12-28T00:00:00Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/v1/master-state/patch")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					payload: Record<string, unknown>;
				};
				serverSettings = body.payload;
				serverRev += 1;
				return new Response(
					JSON.stringify({
						ok: true,
						bridgeId: "br-wave2b",
						masterEpoch: 1,
						stateRev: serverRev,
						domainRev: serverRev,
						domain: "settings",
						updatedAt: "2026-12-28T00:01:00Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response("not found", { status: 404 });
		}) as unknown as typeof fetch;

		const cfg = makeBaseConfig({
			agentName: "루나",
			userName: "대표님",
			speechStyle: "polite",
			persona: "차분한 전략 비서",
			uiPreferences: {
				b2cPersonaUpdatedAt: 2000,
				b2cPersonaFields: {
					personality: "논리적",
					tone: "정중한 해요체",
					rules: "요점 먼저",
					greeting: "안녕하세요 대표님",
					direct: "",
				},
			},
		});

		const pushedPersona = await pushMasterPersonaSettings(cfg, {
			fetchImpl,
			token: "tok-wave2b",
			deviceId: "pc-master",
		});
		expect(pushedPersona).toBe(true);
		expect(serverSettings.bridgeAdapter).toBe("codex");
		expect(serverSettings.bridgeModel).toBe("gpt-5.4");
		expect(serverSettings.personaSync).toMatchObject({
			agentName: "루나",
			userName: "대표님",
			speechStyle: "polite",
			personaUpdatedAt: 2000,
		});
		expect(JSON.stringify(serverSettings)).not.toContain("sk-secret-local-only");

		const pushedBrain = await pushMasterBrainRouting(
			{
				baseUrl: "http://127.0.0.1:3940",
				adapter: "claude",
				model: "claude-opus-4-6",
				reasoningEffort: "medium",
				persistToken: false,
				transportMode: "http",
				bridgeId: "br-wave2b",
			},
			{ fetchImpl, token: "tok-wave2b", deviceId: "pc-master" },
		);
		expect(pushedBrain).toBe(true);
		expect(serverSettings.bridgeAdapter).toBe("claude");
		expect(serverSettings.personaSync).toMatchObject({
			agentName: "루나",
			personaUpdatedAt: 2000,
		});
	});

	it("pulls newer Master persona and refuses stale overwrite unless force=true", async () => {
		const local = makeBaseConfig({
			agentName: "로컬이름",
			uiPreferences: { b2cPersonaUpdatedAt: 5000 },
		});
		saveConfig(local);

		const staleResult = applyMasterPersonaToConfig(local, {
			agentName: "낡은마스터",
			personaUpdatedAt: 4000,
		});
		expect(staleResult.changed).toBe(false);
		expect(staleResult.next.agentName).toBe("로컬이름");

		const fetchImpl = vi.fn(async () =>
			new Response(
				JSON.stringify({
					protocolVersion: 1,
					schemaVersion: 1,
					bridgeId: "br-wave2b",
					masterEpoch: 1,
					stateRev: 9,
					unchanged: false,
					data: {
						settings: {
							personaSync: {
								agentName: "새마스터",
								userName: "대표님",
								speechStyle: "polite",
								persona: "최신 마스터 페르소나",
								personaDisabled: false,
								personaFields: {
									personality: "명확함",
									tone: "해요체",
									rules: "간결하게",
									greeting: "반갑습니다",
									direct: "",
								},
								activeCardId: null,
								personaUpdatedAt: 9000,
							},
						},
					},
					updatedAt: "2026-12-28T00:02:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		) as unknown as typeof fetch;

		const pulled = await pullAndApplyMasterPersonaSettings({
			fetchImpl,
			token: "tok-wave2b",
		});
		expect(pulled.applied).toBe(true);
		expect(pulled.config?.agentName).toBe("새마스터");
		expect(loadConfig()?.agentName).toBe("새마스터");
		expect(loadConfig()?.uiPreferences?.b2cPersonaUpdatedAt).toBe(9000);
	});

	it("pre-chat pull updates local-openai system prompt when Master persona is newer", async () => {
		saveConfig(
			makeBaseConfig({
				agentName: "옛나이아",
				persona: "옛 성격",
				uiPreferences: { b2cPersonaUpdatedAt: 1000 },
			}),
		);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "local-openai",
			model: "qwen3-8b",
			persistToken: false,
			transportMode: "http",
			bridgeId: "br-wave2b",
		});

		let capturedChatBody: Record<string, unknown> | null = null;
		const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/v1/master-state/snapshot")) {
				return new Response(
					JSON.stringify({
						protocolVersion: 1,
						schemaVersion: 1,
						bridgeId: "br-wave2b",
						masterEpoch: 1,
						stateRev: 12,
						unchanged: false,
						data: {
							settings: {
								bridgeAdapter: "local-openai",
								bridgeLocalOpenAiModel: "qwen3-8b",
								personaSync: {
									agentName: "마스터비서",
									persona: "마스터에서 동기화된 성격",
									personaDisabled: false,
									personaUpdatedAt: 9999,
								},
							},
						},
						updatedAt: "2026-12-28T00:03:00Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/v1/chat/stream")) {
				capturedChatBody = JSON.parse(String(init?.body ?? "{}")) as Record<
					string,
					unknown
				>;
				const encoder = new TextEncoder();
				const stream = new ReadableStream({
					start(controller) {
						controller.enqueue(
							encoder.encode('event: delta\ndata: {"text":"안녕"}\n\n'),
						);
						controller.enqueue(
							encoder.encode('event: done\ndata: {"ok":true}\n\n'),
						);
						controller.close();
					},
				});
				return new Response(stream, {
					status: 200,
					headers: { "Content-Type": "text/event-stream" },
				});
			}
			return new Response("not found", { status: 404 });
		}) as unknown as typeof fetch;

		const events: string[] = [];
		const agent = createLocalBridgeAgent({
			emit: (_evt, payload) => events.push(payload),
			fetchImpl,
			getFs: () => createMemoryWebFs(),
		});

		agent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-persona-1",
				messages: [
					{ role: "system", content: "stale-system-prompt" },
					{ role: "user", content: "자기소개해줘" },
				],
			}),
		);
		await vi.waitFor(() => {
			expect(capturedChatBody).not.toBeNull();
		});

		expect(loadConfig()?.agentName).toBe("마스터비서");
		const sentMessages = (capturedChatBody as { messages?: Array<{ role: string; content: string }> } | null)?.messages;
		expect(sentMessages?.[0]?.role).toBe("system");
		expect(sentMessages?.[0]?.content).toContain("마스터비서");
		expect(sentMessages?.[0]?.content).not.toBe("stale-system-prompt");

		// Verify helper keeps existing system prompt when replaceExistingSystem is false
		const kept = injectLocalOpenAiSystemPrompt(
			[{ role: "system", content: "keep-me" }, { role: "user", content: "hi" }],
			undefined,
			"new-sys",
		) as Array<{ role: string; content: string }>;
		expect(kept[0]?.content).toBe("keep-me");
	});

	it("R13 B4: delayed persona snapshot after target switch does not overwrite persona config or persistent cache", async () => {
		saveConfig(
			makeBaseConfig({
				agentName: "브릿지B나이아",
				persona: "현재 유지되어야 할 성격",
				uiPreferences: { b2cPersonaUpdatedAt: 2000 },
			}),
		);
		const cfgA = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "codex" as const,
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br-persona-a",
		};
		const cfgB = {
			baseUrl: "http://127.0.0.1:4999",
			adapter: "codex" as const,
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br-persona-b",
		};
		saveLocalBridgeConfig(cfgA);
		setLocalBridgeToken("tok-a", true, getLocalBridgeTargetKey(cfgA));
		new MasterStateLocalCache().write({
			bridgeId: "br-persona-a",
			masterEpoch: 2,
			stateRev: 40,
			domains: { settings: {} },
			updatedAt: "2026-12-30T00:00:00Z",
			cachedAt: "2026-12-30T00:00:00Z",
		});

		let resolveSnap!: (res: Response) => void;
		const fetchImpl = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolveSnap = resolve;
				}),
		);

		const pullPromise = pullAndApplyMasterPersonaSettings({
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));

		// Switch active bridge target to B before Bridge A's persona snapshot resolves
		saveLocalBridgeConfig(cfgB);
		setLocalBridgeToken("tok-b", true, getLocalBridgeTargetKey(cfgB));

		resolveSnap(
			new Response(
				JSON.stringify({
					protocolVersion: 1,
					schemaVersion: 1,
					bridgeId: "br-persona-a",
					masterEpoch: 1,
					stateRev: 3,
					unchanged: false,
					data: {
						settings: {
							personaSync: {
								agentName: "오염된A나이아",
								persona: "오염된 성격",
								personaDisabled: false,
								personaUpdatedAt: 99999,
							},
						},
					},
					updatedAt: "2026-12-28T00:00:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		const res = await pullPromise;
		expect(res.applied).toBe(false);
		expect(loadConfig()?.agentName).toBe("브릿지B나이아");
		expect(loadConfig()?.persona).toBe("현재 유지되어야 할 성격");
		expect(new MasterStateLocalCache().read("br-persona-a")?.stateRev).toBe(40);
	});

	it("R14 B5: real web-mode + Web Locks + router writeback control & switch-while-locked race", async () => {
		const origLocksDescriptor = Object.getOwnPropertyDescriptor(
			navigator,
			"locks",
		);
		const lockTails = new Map<string, Promise<void>>();
		const serializingLocks: LockManager = {
			async request<T>(
				name: string,
				optionsOrCallback:
					| LockOptions
					| ((lock: Lock | null) => Promise<T> | T),
				maybeCallback?: (lock: Lock | null) => Promise<T> | T,
			): Promise<T> {
				const callback =
					typeof optionsOrCallback === "function"
						? optionsOrCallback
						: maybeCallback;
				if (!callback) {
					throw new TypeError("Lock callback is required");
				}
				const prev = lockTails.get(name) ?? Promise.resolve();
				let release!: () => void;
				const current = new Promise<void>((resolve) => {
					release = resolve;
				});
				const nextTail = prev.then(() => current);
				lockTails.set(name, nextTail);
				await prev;
				try {
					return await callback({ name, mode: "exclusive" } as Lock);
				} finally {
					release();
					if (lockTails.get(name) === nextTail) {
						lockTails.delete(name);
					}
				}
			},
			async query() {
				return { held: [], pending: [] };
			},
		} as LockManager;

		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: serializingLocks,
		});
		setWebAssetsModeForTests(true);

		try {
			expect(isWebMode()).toBe(true);

			const makeMasterSnapshotFetch = (bridgeId: string, stateRev: number) =>
				vi.fn(async () =>
					new Response(
						JSON.stringify({
							protocolVersion: 1,
							schemaVersion: 1,
							bridgeId,
							masterEpoch: 1,
							stateRev,
							unchanged: false,
							data: {
								settings: {
									personaSync: {
										agentName: "A-synced-from-master",
										persona: "A master persona",
										personaDisabled: false,
										personaUpdatedAt: 9999,
									},
								},
							},
							updatedAt: "2026-12-30T00:00:00Z",
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					),
				);

			// 1. Positive control (unchanged workspace):
			//    holding "naia-web-config-write" blocks writeback; releasing commits to fsA.
			localStorage.clear();
			sessionStorage.clear();
			localStorage.setItem("naia-adk-path", WEB_ADK_PATH);

			const fsAControl = createMemoryWebFs();
			await fsAControl.writeBytes(
				`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`,
				new TextEncoder().encode(JSON.stringify({ agentName: "A-old" })),
			);
			setLocalBridgeWebFs(fsAControl);
			saveConfig(
				makeBaseConfig({
					agentName: "A-old",
					persona: "old persona",
					uiPreferences: { b2cPersonaUpdatedAt: 1000 },
				}),
			);
			const cfgAControl = {
				baseUrl: "http://127.0.0.1:41971",
				adapter: "codex" as const,
				persistToken: true,
				transportMode: "http" as const,
				bridgeId: "br-b5-a-control",
			};
			saveLocalBridgeConfig(cfgAControl);
			setLocalBridgeToken(
				"tok-b5-a-control",
				true,
				getLocalBridgeTargetKey(cfgAControl),
			);

			let releaseControlLock!: () => void;
			let controlLockAcquired!: () => void;
			const controlLockReady = new Promise<void>((resolve) => {
				controlLockAcquired = resolve;
			});
			const controlLockHolder = withWebConfigLock(async () => {
				controlLockAcquired();
				await new Promise<void>((resolve) => {
					releaseControlLock = resolve;
				});
			});
			await controlLockReady;

			const controlRes = await pullAndApplyMasterPersonaSettings({
				fetchImpl: makeMasterSnapshotFetch(
					"br-b5-a-control",
					9,
				) as unknown as typeof fetch,
			});
			expect(controlRes.applied).toBe(true);

			// Give the queued writeback microtasks time to block on the held Web Lock
			await new Promise((r) => setTimeout(r, 20));
			const fsABeforeRelease = await fsAControl.readText(
				`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`,
			);
			expect(JSON.parse(fsABeforeRelease ?? "{}").agentName).toBe("A-old");

			// Release lock and drain the writeback queue
			releaseControlLock();
			await controlLockHolder;
			await withWebConfigLock(async () => {});
			await new Promise((r) => setTimeout(r, 20));

			const fsAAfterRelease = await fsAControl.readText(
				`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`,
			);
			expect(JSON.parse(fsAAfterRelease ?? "{}").agentName).toBe(
				"A-synced-from-master",
			);

			// 2. Abort-only control (same workspace, NO bridge/token/WebFS switch):
			//    proves the signal.aborted guard itself blocks writeback independently of switch guards.
			localStorage.clear();
			sessionStorage.clear();
			localStorage.setItem("naia-adk-path", WEB_ADK_PATH);

			const fsAAbortOnly = createMemoryWebFs();
			await fsAAbortOnly.writeBytes(
				`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`,
				new TextEncoder().encode(JSON.stringify({ agentName: "A-old" })),
			);
			setLocalBridgeWebFs(fsAAbortOnly);
			saveConfig(
				makeBaseConfig({
					agentName: "A-old",
					persona: "old persona",
					uiPreferences: { b2cPersonaUpdatedAt: 1000 },
				}),
			);
			const cfgAAbortOnly = {
				baseUrl: "http://127.0.0.1:41971",
				adapter: "codex" as const,
				persistToken: true,
				transportMode: "http" as const,
				bridgeId: "br-b5-a-abort-only",
			};
			saveLocalBridgeConfig(cfgAAbortOnly);
			setLocalBridgeToken(
				"tok-b5-a-abort-only",
				true,
				getLocalBridgeTargetKey(cfgAAbortOnly),
			);

			let releaseAbortOnlyLock!: () => void;
			let abortOnlyLockAcquired!: () => void;
			const abortOnlyLockReady = new Promise<void>((resolve) => {
				abortOnlyLockAcquired = resolve;
			});
			const abortOnlyLockHolder = withWebConfigLock(async () => {
				abortOnlyLockAcquired();
				await new Promise<void>((resolve) => {
					releaseAbortOnlyLock = resolve;
				});
			});
			await abortOnlyLockReady;

			const abortOnly = new AbortController();
			const abortOnlyRes = await pullAndApplyMasterPersonaSettings({
				fetchImpl: makeMasterSnapshotFetch(
					"br-b5-a-abort-only",
					10,
				) as unknown as typeof fetch,
				signal: abortOnly.signal,
			});
			expect(abortOnlyRes.applied).toBe(true);

			// Ensure writeback is queued on the held Web Lock, then abort WITHOUT switching bridge/token/WebFS
			await new Promise((r) => setTimeout(r, 20));
			abortOnly.abort();

			releaseAbortOnlyLock();
			await abortOnlyLockHolder;
			await withWebConfigLock(async () => {});
			await new Promise((r) => setTimeout(r, 20));

			const fsAAbortOnlyText = await fsAAbortOnly.readText(
				`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`,
			);
			expect(JSON.parse(fsAAbortOnlyText ?? "{}").agentName).toBe("A-old");

			// 3. Race test (abort + switch to Workspace B while locked):
			//    abort & switch active bridge config, token, and WebFS to fsB before lock release.
			localStorage.clear();
			sessionStorage.clear();
			localStorage.setItem("naia-adk-path", WEB_ADK_PATH);

			const fsA = createMemoryWebFs();
			const fsB = createMemoryWebFs();
			await fsA.writeBytes(
				`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`,
				new TextEncoder().encode(JSON.stringify({ agentName: "A-old" })),
			);
			await fsB.writeBytes(
				`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`,
				new TextEncoder().encode(JSON.stringify({ agentName: "B" })),
			);

			setLocalBridgeWebFs(fsA);
			saveConfig(
				makeBaseConfig({
					agentName: "A-old",
					persona: "old persona",
					uiPreferences: { b2cPersonaUpdatedAt: 1000 },
				}),
			);
			const cfgA = {
				baseUrl: "http://127.0.0.1:41971",
				adapter: "codex" as const,
				persistToken: true,
				transportMode: "http" as const,
				bridgeId: "br-b5-a",
			};
			const cfgB = {
				baseUrl: "http://127.0.0.1:41972",
				adapter: "codex" as const,
				persistToken: true,
				transportMode: "http" as const,
				bridgeId: "br-b5-b",
			};
			saveLocalBridgeConfig(cfgA);
			setLocalBridgeToken("tok-b5-a", true, getLocalBridgeTargetKey(cfgA));

			let releaseRaceLock!: () => void;
			let raceLockAcquired!: () => void;
			const raceLockReady = new Promise<void>((resolve) => {
				raceLockAcquired = resolve;
			});
			const raceLockHolder = withWebConfigLock(async () => {
				raceLockAcquired();
				await new Promise<void>((resolve) => {
					releaseRaceLock = resolve;
				});
			});
			await raceLockReady;

			const raceAc = new AbortController();
			const raceRes = await pullAndApplyMasterPersonaSettings({
				fetchImpl: makeMasterSnapshotFetch(
					"br-b5-a",
					11,
				) as unknown as typeof fetch,
				signal: raceAc.signal,
			});
			expect(raceRes.applied).toBe(true);

			// Ensure A's writeback is queued on the held Web Lock before aborting & switching
			await new Promise((r) => setTimeout(r, 20));

			// Abort A's pending writeback AND switch active bridge config, token, and WebFS to B BEFORE releasing the Web Lock
			raceAc.abort();
			saveLocalBridgeConfig(cfgB);
			setLocalBridgeToken("tok-b5-b", true, getLocalBridgeTargetKey(cfgB));
			setLocalBridgeWebFs(fsB);

			releaseRaceLock();
			await raceLockHolder;
			await withWebConfigLock(async () => {});
			await new Promise((r) => setTimeout(r, 20));

			const bConfigText = await fsB.readText(
				`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`,
			);
			const aConfigText = await fsA.readText(
				`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`,
			);
			expect(JSON.parse(bConfigText ?? "{}").agentName).toBe("B");
			expect(JSON.parse(aConfigText ?? "{}").agentName).toBe("A-old");
		} finally {
			setWebAssetsModeForTests(null);
			setLocalBridgeWebFs(null);
			if (origLocksDescriptor) {
				Object.defineProperty(navigator, "locks", origLocksDescriptor);
			} else {
				delete (navigator as unknown as { locks?: unknown }).locks;
			}
		}
	});
});

describe("Wave 2B: Settings asset upload approval bypass & relay >16MB OPFS fallback", () => {
	beforeEach(() => {
		localStorage.clear();
		setLocalBridgeWebFs(null);
		setLocalBridgeToken("tok-fs");
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "codex",
			persistToken: false,
			transportMode: "http",
			bridgeId: "br-fs",
		});
	});

	afterEach(() => {
		setLocalBridgeWebFs(null);
		clearLocalBridgeToken();
		vi.restoreAllMocks();
	});

	it("sends X-Naia-User-Action: 1 on Bridge FS upload/delete without triggering approval", async () => {
		const seenHeaders: Array<{ url: string; userAction: string | null }> = [];
		const onApprovalRequired = vi.fn();
		const bridgeFiles = new Map<string, Uint8Array>();

		const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const headers = new Headers(init?.headers);
			seenHeaders.push({
				url,
				userAction: headers.get("x-naia-user-action"),
			});
			if (url.includes("/v1/fs/mkdir")) {
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			if (url.includes("/v1/fs/exists")) {
				const p = new URL(url).searchParams.get("path") ?? "";
				return new Response(
					JSON.stringify({ exists: bridgeFiles.has(p) }),
					{ status: 200 },
				);
			}
			if (url.includes("/v1/fs/write")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					path: string;
					dataBase64: string;
				};
				bridgeFiles.set(body.path, Uint8Array.from(atob(body.dataBase64), (c) => c.charCodeAt(0)));
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			if (url.includes("/v1/fs/remove-file")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as { path: string };
				bridgeFiles.delete(body.path);
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		}) as unknown as typeof fetch;

		setLocalBridgeWebFs(
			createLocalBridgeWebFs({
				baseUrl: () => "http://127.0.0.1:3940",
				getToken: () => "tok-fs",
				fetchImpl,
				onApprovalRequired,
			}),
		);

		const savedPath = await importWebSettingsAsset("vrm-files", makeMinimalVrmFile("hero.vrm"));
		expect(savedPath).toBe(`${WEB_SETTINGS_VRM_DIR}/hero.vrm`);
		expect(onApprovalRequired).not.toHaveBeenCalled();

		const mkdirCall = seenHeaders.find((h) => h.url.includes("/v1/fs/mkdir"));
		const writeCall = seenHeaders.find((h) => h.url.includes("/v1/fs/write"));
		expect(mkdirCall?.userAction).toBe("1");
		expect(writeCall?.userAction).toBe("1");

		await removeWebSettingsAsset(savedPath);
		const removeCall = seenHeaders.find((h) => h.url.includes("/v1/fs/remove-file"));
		expect(removeCall?.userAction).toBe("1");
		expect(onApprovalRequired).not.toHaveBeenCalled();
	});

	it("falls back to OPFS on relay 413/too-large and unifies listing, reading, and deletion across Bridge + OPFS", async () => {
		const opfsMem = createMemoryWebFs();
		const bridgeMem = createMemoryWebFs();

		// Mock OPFS storage handle via navigator.storage.getDirectory? Even better:
		// seed bridgeMem to throw local_bridge_relay_file_too_large on writeBytes,
		// and spy on web-fs getOpfsWebFs via createLocalBridgeWebFs + setLocalBridgeWebFs.
		const origWrite = bridgeMem.writeBytes.bind(bridgeMem);
		bridgeMem.writeBytes = async (path, data, opts) => {
			if (path.endsWith("relay-big.vrm")) {
				throw new Error("local_bridge_relay_file_too_large");
			}
			return origWrite(path, data, opts);
		};

		// Populate one asset in Bridge FS and one in OPFS via module-level helpers
		const webFsMod = await import("../web-fs");
		// Note: getOpfsWebFs() returns activeFs when testFs is null.
		// To test both Bridge FS and OPFS cleanly, install a fake OPFS directory on navigator.storage.
		const opfsFiles = opfsMem.files;
		const opfsDirs = new Set<string>([""]);
		const ensureOpfsDirAncestors = (fullPath: string) => {
			const parts = fullPath.split("/").filter(Boolean);
			let acc = "";
			for (const p of parts) {
				acc = acc ? `${acc}/${p}` : p;
				opfsDirs.add(acc);
			}
		};
		const makeDirHandle = (prefix: string): FileSystemDirectoryHandle =>
			({
				kind: "directory",
				name: prefix,
				async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
					const fullPath = prefix ? `${prefix}/${name}` : name;
					if (opts?.create) {
						ensureOpfsDirAncestors(fullPath);
						return makeDirHandle(fullPath);
					}
					if (!opfsDirs.has(fullPath)) {
						throw new DOMException("Not found", "NotFoundError");
					}
					return makeDirHandle(fullPath);
				},
				async getFileHandle(name: string, opts?: { create?: boolean }) {
					const fullPath = prefix ? `${prefix}/${name}` : name;
					if (!opts?.create && !opfsFiles.has(fullPath)) {
						throw new DOMException("Not found", "NotFoundError");
					}
					return {
						kind: "file",
						name,
						async getFile() {
							const b = opfsFiles.get(fullPath) ?? new Uint8Array();
							const copy = new ArrayBuffer(b.byteLength);
							new Uint8Array(copy).set(b);
							return new File([copy], name);
						},
						async createWritable() {
							const chunks: Uint8Array[] = [];
							return {
								async write(data: BufferSource | Blob | string) {
									if (data instanceof Uint8Array) {
										chunks.push(new Uint8Array(data));
									} else if (ArrayBuffer.isView(data)) {
										chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
									} else if (data instanceof ArrayBuffer) {
										chunks.push(new Uint8Array(data));
									} else if (data instanceof Blob) {
										chunks.push(new Uint8Array(await data.arrayBuffer()));
									} else if (typeof data === "string") {
										chunks.push(new TextEncoder().encode(data));
									}
								},
								async close() {
									const total = chunks.reduce((s, c) => s + c.byteLength, 0);
									const merged = new Uint8Array(total);
									let offset = 0;
									for (const c of chunks) {
										merged.set(c, offset);
										offset += c.byteLength;
									}
									opfsFiles.set(fullPath, merged);
								},
								async abort() {},
							};
						},
					} as unknown as FileSystemFileHandle;
				},
				async removeEntry(name: string) {
					const fullPath = prefix ? `${prefix}/${name}` : name;
					if (!opfsFiles.has(fullPath)) {
						throw new DOMException("Not found", "NotFoundError");
					}
					opfsFiles.delete(fullPath);
				},
				async *entries() {
					const dirPrefix = prefix ? `${prefix}/` : "";
					const seen = new Set<string>();
					for (const key of opfsFiles.keys()) {
						if (!key.startsWith(dirPrefix)) continue;
						const rest = key.slice(dirPrefix.length);
						const slash = rest.indexOf("/");
						const name = slash >= 0 ? rest.slice(0, slash) : rest;
						if (!name || seen.has(name)) continue;
						seen.add(name);
						yield [name, { kind: slash >= 0 ? "directory" : "file", name }];
					}
				},
			}) as unknown as FileSystemDirectoryHandle;

		const origStorage = navigator.storage;
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: {
				getDirectory: async () => makeDirHandle(""),
			},
		});

		try {
			webFsMod.setLocalBridgeWebFs(bridgeMem);
			// Seed a Bridge-only VRM and a Bridge-only background
			await bridgeMem.writeBytes(
				`${WEB_ADK_OPFS_DIR}/naia-settings/vrm-files/bridge-small.vrm`,
				new Uint8Array([1, 2, 3]),
			);
			await bridgeMem.writeBytes(
				`${WEB_ADK_OPFS_DIR}/naia-settings/background/bridge-bg.png`,
				new Uint8Array([1, 2, 3]),
			);
			ensureOpfsDirAncestors(`${WEB_ADK_OPFS_DIR}/naia-settings/background`);
			opfsFiles.set(
				`${WEB_ADK_OPFS_DIR}/naia-settings/background/opfs-bg.png`,
				new Uint8Array([4, 5, 6]),
			);

			// Importing relay-big.vrm hits local_bridge_relay_file_too_large -> falls back to OPFS!
			const imported = await importWebSettingsAsset(
				"vrm-files",
				makeMinimalVrmFile("relay-big.vrm"),
			);
			expect(imported).toBe(`${WEB_SETTINGS_VRM_DIR}/relay-big.vrm`);
			expect(
				opfsFiles.has(`${WEB_ADK_OPFS_DIR}/naia-settings/vrm-files/relay-big.vrm`),
			).toBe(true);

			// Unified listing merges Bridge FS + OPFS
			const vrms = await listWebVrmPaths();
			expect(vrms).toEqual([
				`${WEB_SETTINGS_VRM_DIR}/bridge-small.vrm`,
				`${WEB_SETTINGS_VRM_DIR}/relay-big.vrm`,
			]);
			const bgs = await listWebBackgroundPaths();
			expect(bgs).toEqual([
				`${WEB_SETTINGS_BACKGROUND_DIR}/bridge-bg.png`,
				`${WEB_SETTINGS_BACKGROUND_DIR}/opfs-bg.png`,
			]);

			// getWebWorkspaceFile falls back to OPFS when file is absent on Bridge FS
			const loaded = await getWebWorkspaceFile(
				`${WEB_SETTINGS_VRM_DIR}/relay-big.vrm`,
				{ allowBundledFallback: false },
			);
			expect(loaded.name).toBe("relay-big.vrm");
			expect(loaded.size).toBe(20);

			// removeWebSettingsAsset removes OPFS-stored asset cleanly
			await removeWebSettingsAsset(`${WEB_SETTINGS_VRM_DIR}/relay-big.vrm`);
			expect(
				opfsFiles.has(`${WEB_ADK_OPFS_DIR}/naia-settings/vrm-files/relay-big.vrm`),
			).toBe(false);
		} finally {
			Object.defineProperty(navigator, "storage", {
				configurable: true,
				value: origStorage,
			});
		}
	});

	it("R15 B7: switching active WebFS from Bridge WebFS to real OPFS while pullAndApplyMasterPersonaSettings is in flight aborts saveConfig and writeback even with unchanged bridge credential", async () => {
		const webFsMod = await import("../web-fs");
		setWebAssetsModeForTests(true);
		webFsMod.setWebFsForTests(null);

		const opfsFiles = new Map<string, Uint8Array>();
		const opfsDirs = new Set<string>([""]);
		const ensureOpfsDirAncestors = (fullPath: string) => {
			const parts = fullPath.split("/").filter(Boolean);
			let acc = "";
			for (const p of parts) {
				acc = acc ? `${acc}/${p}` : p;
				opfsDirs.add(acc);
			}
		};
		const makeDirHandle = (prefix: string): FileSystemDirectoryHandle =>
			({
				kind: "directory",
				name: prefix,
				async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
					const fullPath = prefix ? `${prefix}/${name}` : name;
					if (opts?.create) {
						ensureOpfsDirAncestors(fullPath);
						return makeDirHandle(fullPath);
					}
					if (!opfsDirs.has(fullPath)) {
						throw new DOMException("Not found", "NotFoundError");
					}
					return makeDirHandle(fullPath);
				},
				async getFileHandle(name: string, opts?: { create?: boolean }) {
					const fullPath = prefix ? `${prefix}/${name}` : name;
					if (!opts?.create && !opfsFiles.has(fullPath)) {
						throw new DOMException("Not found", "NotFoundError");
					}
					return {
						kind: "file",
						name,
						async getFile() {
							const b = opfsFiles.get(fullPath) ?? new Uint8Array();
							const copy = new ArrayBuffer(b.byteLength);
							new Uint8Array(copy).set(b);
							return new File([copy], name);
						},
						async createWritable() {
							const chunks: Uint8Array[] = [];
							return {
								async write(data: BufferSource | Blob | string) {
									if (data instanceof Uint8Array) {
										chunks.push(new Uint8Array(data));
									} else if (ArrayBuffer.isView(data)) {
										chunks.push(
											new Uint8Array(
												data.buffer,
												data.byteOffset,
												data.byteLength,
											),
										);
									} else if (data instanceof ArrayBuffer) {
										chunks.push(new Uint8Array(data));
									} else if (data instanceof Blob) {
										chunks.push(new Uint8Array(await data.arrayBuffer()));
									} else if (typeof data === "string") {
										chunks.push(new TextEncoder().encode(data));
									}
								},
								async close() {
									const total = chunks.reduce((s, c) => s + c.byteLength, 0);
									const merged = new Uint8Array(total);
									let offset = 0;
									for (const c of chunks) {
										merged.set(c, offset);
										offset += c.byteLength;
									}
									opfsFiles.set(fullPath, merged);
								},
								async abort() {},
							};
						},
					} as unknown as FileSystemFileHandle;
				},
				async removeEntry(name: string) {
					const fullPath = prefix ? `${prefix}/${name}` : name;
					if (!opfsFiles.has(fullPath)) {
						throw new DOMException("Not found", "NotFoundError");
					}
					opfsFiles.delete(fullPath);
				},
				async *entries() {
					const dirPrefix = prefix ? `${prefix}/` : "";
					const seen = new Set<string>();
					for (const key of opfsFiles.keys()) {
						if (!key.startsWith(dirPrefix)) continue;
						const rest = key.slice(dirPrefix.length);
						const slash = rest.indexOf("/");
						const name = slash >= 0 ? rest.slice(0, slash) : rest;
						if (!name || seen.has(name)) continue;
						seen.add(name);
						yield [name, { kind: slash >= 0 ? "directory" : "file", name }];
					}
				},
			}) as unknown as FileSystemDirectoryHandle;

		const origStorage = navigator.storage;
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: {
				getDirectory: async () => makeDirHandle(""),
			},
		});

		const bridgeFs = createMemoryWebFs();
		try {
			localStorage.setItem("naia-adk-path", WEB_ADK_PATH);
			const bridgeCfg = {
				baseUrl: "http://127.0.0.1:41977",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "http" as const,
				bridgeId: "br_r15_b7",
			};
			saveLocalBridgeConfig(bridgeCfg);
			setLocalBridgeToken(
				"tok_r15_b7_unchanged",
				true,
				getLocalBridgeTargetKey(bridgeCfg),
			);
			saveConfig({
				provider: "nextain",
				model: "gpt-6.1-terra",
				agentName: "Initial-Bridge-Name",
			} as AppConfig);

			// Start pull on Bridge WebFS
			webFsMod.setLocalBridgeWebFs(bridgeFs);
			expect(webFsMod.isLocalBridgeWebFsActive()).toBe(true);
			expect(webFsMod.getWebFs()).toBe(bridgeFs);

			let resolvePull!: (res: Response) => void;
			const pullStarted = new Promise<void>((resolve) => {
				const fetchImpl = vi.fn(async () => {
					resolve();
					return new Promise<Response>((res) => {
						resolvePull = res;
					});
				});
				(globalThis as { __r15B7Fetch?: typeof fetch }).__r15B7Fetch =
					fetchImpl as unknown as typeof fetch;
			});

			const pullPromise = pullAndApplyMasterPersonaSettings({
				config: bridgeCfg,
				fetchImpl: (globalThis as { __r15B7Fetch?: typeof fetch })
					.__r15B7Fetch!,
			});
			await pullStarted;

			// Switch active WebFS to real OPFS backend while bridge credential stays unchanged
			webFsMod.setLocalBridgeWebFs(null);
			expect(webFsMod.isLocalBridgeWebFsActive()).toBe(false);
			expect(webFsMod.getWebFs()).toBe(webFsMod.getOpfsWebFs());
			expect(webFsMod.getWebFs()).not.toBe(bridgeFs);

			saveConfig({
				provider: "nextain",
				model: "gpt-6.1-terra",
				agentName: "OPFS-Live",
			} as AppConfig);
			await webFsMod
				.getOpfsWebFs()
				.writeBytes(
					`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`,
					new TextEncoder().encode(JSON.stringify({ agentName: "OPFS-Live" })),
				);

			// Deliver delayed pull response with stale Bridge persona
			resolvePull(
				new Response(
					JSON.stringify({
						protocolVersion: 1,
						schemaVersion: 1,
						bridgeId: "br_r15_b7",
						masterEpoch: 1,
						stateRev: 9,
						unchanged: false,
						data: {
							settings: {
								personaSync: {
									agentName: "Bridge-Stale",
									personaUpdatedAt: Date.now() + 60_000,
								},
							},
						},
						updatedAt: "2026-12-30T02:00:00Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

			const result = await pullPromise;
			expect(result).toEqual({ applied: false, config: null });
			expect(loadConfig()?.agentName).toBe("OPFS-Live");
			const opfsConfigText = await webFsMod
				.getOpfsWebFs()
				.readText(`${WEB_ADK_OPFS_DIR}/naia-settings/config.json`);
			expect(JSON.parse(opfsConfigText ?? "{}").agentName).toBe("OPFS-Live");
		} finally {
			Object.defineProperty(navigator, "storage", {
				configurable: true,
				value: origStorage,
			});
			webFsMod.setLocalBridgeWebFs(null);
			setWebAssetsModeForTests(null);
			delete (globalThis as { __r15B7Fetch?: typeof fetch }).__r15B7Fetch;
		}
	});
});

import {
	AX_TOOL_NAMES,
	executeAxTool,
	previewAxPagePublish,
} from "../../apps/ax-dashboard/ax-tools";
import { deployStaticPage } from "../../apps/workspace/staticPagesApi";
import { useAppStore } from "../../stores/app";
import { getBridgeForApp } from "../active-bridge";
import {
	type AppDescriptor,
	DEFAULT_APP_BRIDGE_WAIT_MS,
	DEFAULT_APP_TOOL_TIMEOUT_MS,
	type NaiaTool,
	appRegistry,
	getActiveAppBridge,
	validateAppToolParameters,
	waitForActiveAppBridge,
} from "../app-registry";
import { SKILL_OPEN_APP, executeOpenAppSkill } from "../app-launcher-skill";
import { SKILL_YOUTUBE_BGM, executeBgmSkill } from "../bgm-skill";
import { LAB_GATEWAY_URL } from "../config";
import {
	APPSTORE_TOOL_NAMES,
	APPSTORE_WRITE_TOOL_NAMES,
	type AppStoreToolDeps,
	executeAppStoreTool,
} from "./web-appstore-tools";
import {
	type AdkSkillDocument,
	type AdkSkillSummary,
	listAdkSkills,
	readAdkSkill,
} from "./vivari-adk-skills";
import { createVivariMountHost, resolveVivariMountPath } from "./vivari-mount";
import { WEB_ADK_OPFS_DIR } from "./web-adk-path";
import { recordVivariSessionEvent } from "./vivari-session-monitor";
import type {
	TerminalExecEvent,
	TerminalExecRunResult,
	WebFetchResult,
} from "./vivari-terminal-service";
import {
	createTerminalExecScheduler,
	executeTerminalExec,
	executeWebFetch,
} from "./vivari-terminal-service";
import { type WebFs, getWebFs } from "./web-fs";
import {
	type WorkspaceKbHit,
	type WorkspaceKbSource,
	compileWorkspaceKb,
	listWorkspaceKbSources,
	searchWorkspaceKb,
} from "./web-kb-bridge";
import {
	type WebMemoryFact,
	deleteWebMemoryFact,
	listWebMemoryFacts,
	saveWebMemoryFact,
	searchWebMemoryFacts,
} from "./web-memory-store";
import { resolveWebConversationsDir } from "./web-workspace-commands";

const MAX_FILE_BYTES = 512 * 1024;
const WORKSPACE_TEXT_EXTENSIONS = new Set<string>([
	".md",
	".txt",
	".csv",
	".json",
	".jsonl",
	".html",
	".htm",
	".css",
	".js",
	".mjs",
	".ts",
	".tsx",
	".jsx",
	".yml",
	".yaml",
	".xml",
	".svg",
	".py",
	".sh",
	".sql",
	".log",
]);

function isWorkspaceTextPath(filePath: string): boolean {
	const slashIndex = filePath.lastIndexOf("/");
	const baseName = slashIndex >= 0 ? filePath.slice(slashIndex + 1) : filePath;
	const dotIndex = baseName.lastIndexOf(".");
	if (dotIndex <= 0) return false;
	return WORKSPACE_TEXT_EXTENSIONS.has(baseName.slice(dotIndex).toLowerCase());
}
const WRITE_LOCK = "naia-ax-opfs-write";
export const APP_WRITE_LOCK = "naia-app-write";
const SYNC_CHANNEL = "naia-ax-sync";
const INVALID_REQUEST = "vivari_workspace_invalid_request";
const FILE_TOO_LARGE = "vivari_workspace_file_too_large";
const WRITE_DENIED = "vivari_workspace_write_denied";
const WORKSPACE_REQUEST = "guest/workspace";
export const VIVARI_WORKSPACE_WRITE_TOOL = "vivari_workspace_write";

const AX_TOOL_NAME_SET = new Set<string>(AX_TOOL_NAMES);
const APPSTORE_TOOL_NAME_SET = new Set<string>(APPSTORE_TOOL_NAMES);
const AX_WRITE_TOOLS = new Set<string>([
	"skill_ax_doc_write",
	"skill_ax_doc_delete",
	"skill_ax_hwpx_fill",
	"skill_ax_xlsx_write",
	"skill_ax_pptx_write",
	"skill_ax_schedule_upsert",
	"skill_ax_schedule_complete",
	"skill_ax_schedule_delete",
	"skill_ax_page_publish",
]);

interface WorkspaceChange {
	scope: string;
	path: string;
}

export type VivariWorkspaceWriteApproval = (
	change: WorkspaceChange,
	payload: { content: string } | { base64: string },
) => Promise<boolean | AbortSignal>;

const WEB_REMOTE_KEY_STORAGE_KEY = "naia-remote-key";

export interface WorkspaceRpcDeps {
	fs?: WebFs;
	withLock?: <T>(name: string, job: () => Promise<T>) => Promise<T>;
	notify?: (change: WorkspaceChange) => void;
	authorizeWrite?: VivariWorkspaceWriteApproval;
	signal?: AbortSignal;
	fetch?: typeof fetch;
	webSearchUrl?: string;
	webFetchUrl?: string;
	runTerminalCommand?: (
		command: string,
		options: { cwd: string; signal?: AbortSignal },
	) => Promise<TerminalExecRunResult>;
	onTerminalExecEvent?: (event: TerminalExecEvent) => void;
	terminalTimeoutMs?: number;
	apiKey?: string;
	appStoreDeps?: AppStoreToolDeps;
	deployStaticPageImpl?: typeof deployStaticPage;
	executeBgm?: (args: Record<string, unknown>) => Promise<string>;
	executeOpenApp?: (args: Record<string, unknown>) => Promise<string>;
	registry?: Pick<typeof appRegistry, "get" | "list">;
	dispatchAppTool?: (
		app: AppDescriptor,
		tool: NaiaTool,
		args: Record<string, unknown>,
	) => Promise<string>;
	appToolTimeoutMs?: number;
	bridgeWaitTimeoutMs?: number;
	getActiveApp?: () => string | null;
	setActiveApp?: (appId: string | null) => void;
}

function resolveWebSearchApiKey(explicitApiKey?: string): string {
	const direct = explicitApiKey?.trim();
	if (direct) return direct;
	try {
		if (typeof globalThis.localStorage !== "undefined") {
			return globalThis.localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)?.trim() ?? "";
		}
	} catch {
		// Ignore restricted storage access errors.
	}
	return "";
}

export interface WorkspaceSystemInfoResult {
	platform: string;
	userAgent: string;
	hardwareConcurrency: number | null;
	deviceMemory: number | null;
	webgpuAvailable: boolean;
	storage: {
		usageBytes: number | null;
		quotaBytes: number | null;
		availableBytes: number | null;
		persisted: boolean | null;
	};
	conversationsDir: string;
}

export interface WorkspaceWebSearchHit {
	title: string;
	url: string;
	snippet?: string;
}

export interface WorkspaceWebSearchResult {
	results: WorkspaceWebSearchHit[];
	source: string;
	error?: string;
}

export type WorkspaceWebFetchResult = WebFetchResult;

export interface WorkspaceTerminalExecResult {
	output: string;
	isError: boolean;
	cwd: string;
	durationMs: number;
	truncated: boolean;
}

type WorkspaceResult =
	| { base64: string | null; text?: string | null }
	| { text: string | null }
	| { entries: string[] }
	| { bytes: number }
	| { skills: AdkSkillSummary[] }
	| { skill: AdkSkillDocument | null }
	| { output: string; isError: boolean }
	| WorkspaceWebFetchResult
	| WorkspaceTerminalExecResult
	| { facts: WebMemoryFact[] }
	| { fact: WebMemoryFact }
	| { deleted: boolean }
	| { sources: WorkspaceKbSource[] }
	| { scope: string; sources: number; cards: number }
	| { scope: string; totalCards: number; hits: WorkspaceKbHit[] }
	| WorkspaceSystemInfoResult
	| WorkspaceWebSearchResult;

export interface VivariWorkspaceFrame {
	id?: number | string | null;
	method?: string;
	params?: Record<string, unknown>;
}

type WorkspaceResponse =
	| {
			method: "guest/workspaceResult";
			params: { id: string; result: WorkspaceResult };
	  }
	| { method: "guest/workspaceResult"; params: { id: string; error: string } };

function defaultLock<T>(name: string, job: () => Promise<T>): Promise<T> {
	return (
		(globalThis.navigator?.locks?.request(name, job) as
			| Promise<T>
			| undefined) ?? job()
	);
}

function broadcast(change: WorkspaceChange): void {
	if (typeof BroadcastChannel === "undefined") return;
	const channel = new BroadcastChannel(SYNC_CHANNEL);
	try {
		channel.postMessage({ type: "ax_workspace_changed", ...change });
	} finally {
		channel.close();
	}
}

function decodeBase64(value: string): Uint8Array {
	if (value.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) {
		throw new Error(FILE_TOO_LARGE);
	}
	try {
		return Uint8Array.from(atob(value), (byte) => byte.charCodeAt(0));
	} catch {
		throw new Error(INVALID_REQUEST);
	}
}

function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += 0x4000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x4000));
	}
	return btoa(binary);
}

function parseToolArgs(rawArgs: unknown): Record<string, unknown> {
	if (
		rawArgs !== undefined &&
		(typeof rawArgs !== "object" ||
			rawArgs === null ||
			Array.isArray(rawArgs))
	) {
		throw new Error(INVALID_REQUEST);
	}
	return (rawArgs as Record<string, unknown> | undefined) ?? {};
}

function parseBgmToolOutput(output: string): {
	output: string;
	isError: boolean;
} {
	let isError = output.startsWith("Error:");
	if (!isError) {
		try {
			if ((JSON.parse(output) as { ok?: unknown }).ok === false) {
				isError = true;
			}
		} catch {
			// Plain-text responses are treated as success.
		}
	}
	return { output, isError };
}

function findRegisteredAppTool(
	registry: Pick<typeof appRegistry, "list">,
	toolName: string,
): { app: AppDescriptor; tool: NaiaTool } | null {
	for (const app of registry.list()) {
		if (app.source === "installed" && app.storeSignatureVerified === false) {
			continue;
		}
		const tool = app.tools?.find((item) => item.name === toolName);
		if (tool) return { app, tool };
	}
	return null;
}

function formatTerminalClockHms(timestampMs: number): string {
	const d = new Date(timestampMs);
	const hh = String(d.getHours()).padStart(2, "0");
	const mi = String(d.getMinutes()).padStart(2, "0");
	const ss = String(d.getSeconds()).padStart(2, "0");
	return `${hh}:${mi}:${ss}`;
}

function defaultTerminalExecLogger(event: TerminalExecEvent): void {
	const clock = formatTerminalClockHms(event.timestamp);
	try {
		if (event.phase === "start") {
			recordVivariSessionEvent({
				kind: "command",
				summary: `[${clock}] $ ${event.command}`,
				timestamp: event.timestamp,
			});
			return;
		}
		recordVivariSessionEvent({
			kind: event.isError ? "error" : "tool_result",
			summary: `[${clock}] terminal_exec ${event.isError ? "failed" : "done"} (${event.command})`,
			timestamp: event.timestamp,
		});
	} catch {
		// Session logging must never break the terminal result path.
	}
}

/** Each operation reads or writes the shell's OPFS through the existing path map. */
export function createVivariWorkspaceHandler(deps: WorkspaceRpcDeps = {}) {
	const fs = deps.fs ?? getWebFs();
	const host = createVivariMountHost({ fs });
	const withLock = deps.withLock ?? defaultLock;
	const notify = deps.notify ?? broadcast;
	const authorizeWrite = deps.authorizeWrite;
	const scheduleTerminalExec = createTerminalExecScheduler();
	const logTerminalExec = deps.onTerminalExecEvent ?? defaultTerminalExecLogger;
	const runTerminalExec =
		deps.runTerminalCommand ??
		(async (
			command: string,
			options: { cwd: string; signal?: AbortSignal },
		): Promise<TerminalExecRunResult> => {
			const { runVivariTerminalCommand } = await import(
				"./vivari-codex-engine"
			);
			const result = await runVivariTerminalCommand(command, {
				fs,
				cwd: options.cwd,
				signal: options.signal,
				fetchFn: deps.fetch,
				webFetchUrl: deps.webFetchUrl,
				authorizeWrite: authorizeWrite
					? async (change, payload) => authorizeWrite(change, payload)
					: undefined,
			});
			return {
				output: result.output,
				isError: result.isError,
				cwd: result.cwd,
			};
		});
	const executeBgm =
		deps.executeBgm ?? ((args: Record<string, unknown>) => executeBgmSkill(args));
	const registry = deps.registry ?? appRegistry;
	const getActiveApp =
		deps.getActiveApp ?? (() => useAppStore.getState().activeApp);
	const setActiveApp =
		deps.setActiveApp ?? ((id: string | null) => useAppStore.getState().setActiveApp(id));
	const appToolTimeoutMs =
		typeof deps.appToolTimeoutMs === "number" &&
		Number.isFinite(deps.appToolTimeoutMs) &&
		deps.appToolTimeoutMs > 0
			? deps.appToolTimeoutMs
			: DEFAULT_APP_TOOL_TIMEOUT_MS;
	const bridgeWaitTimeoutMs =
		typeof deps.bridgeWaitTimeoutMs === "number" &&
		Number.isFinite(deps.bridgeWaitTimeoutMs) &&
		deps.bridgeWaitTimeoutMs > 0
			? deps.bridgeWaitTimeoutMs
			: Math.min(DEFAULT_APP_BRIDGE_WAIT_MS, appToolTimeoutMs);
	const executeOpenApp =
		deps.executeOpenApp ??
		((args: Record<string, unknown>) =>
			executeOpenAppSkill(args, {
				listApps: () => registry.list(),
				setActiveApp: (id) => setActiveApp(id),
				bridgeTimeoutMs: bridgeWaitTimeoutMs,
			}));
	const dispatchAppTool =
		deps.dispatchAppTool ??
		(async (
			app: AppDescriptor,
			tool: NaiaTool,
			args: Record<string, unknown>,
		): Promise<string> => {
			let bridge = getActiveAppBridge(app.id, tool.name);
			if (!bridge) {
				if (getActiveApp() !== app.id) {
					setActiveApp(app.id);
				}
				bridge =
					(await waitForActiveAppBridge(
						app.id,
						bridgeWaitTimeoutMs,
						tool.name,
					)) ?? getBridgeForApp(app.id);
			} else if (getActiveApp() !== app.id) {
				setActiveApp(app.id);
			}
			return bridge.callTool(tool.name, args, {
				timeoutMs: appToolTimeoutMs,
			});
		});

	async function executePagePublishChecked(
		toolArgs: Record<string, unknown>,
	): Promise<{ output: string; isError: boolean }> {
		let preview: Awaited<ReturnType<typeof previewAxPagePublish>>;
		try {
			preview = await previewAxPagePublish(toolArgs, fs);
		} catch (err) {
			return {
				output: `Error: ${err instanceof Error ? err.message : String(err)}`,
				isError: true,
			};
		}
		const toolDeps = {
			fs,
			deployStaticPageImpl: deps.deployStaticPageImpl ?? deployStaticPage,
		};
		if (preview.visibility !== "public") {
			// Private deploys mint a token-gated link only: run immediately
			// without a public-visibility approval.
			const res = await executeAxTool(
				"skill_ax_page_publish",
				toolArgs,
				toolDeps,
			);
			return { output: res.output, isError: Boolean(res.isError) };
		}
		// Public pages are world-readable: ALWAYS require explicit user
		// approval here. This path never consults session auto-approval, and
		// `skill_ax_page_publish` must never be added to
		// AUTO_APPROVE_AX_WRITE_TARGETS, so the chat layer cannot bypass it.
		const topFiles = preview.files.slice(0, 8).map((file) => file.path);
		const summary = [
			"공개 페이지 게시 승인 요청",
			`대상 경로: ${preview.safeSource}`,
			"공개 범위: public — 누구나 접근 가능한 공개 페이지",
			`예정 슬러그/URL: https://p.naia.land/.../${preview.pageSlug}`,
			`포함 파일: ${preview.files.length}개 (${topFiles.join(", ")})${preview.files.length > topFiles.length ? " 외" : ""} · 합계 ${preview.totalBytes} bytes`,
		].join("\n");
		try {
			const res = await runApprovedAction(
				{ scope: "ax", path: "skill_ax_page_publish" },
				{ content: summary },
				() =>
					executeAxTool("skill_ax_page_publish", toolArgs, toolDeps),
			);
			return { output: res.output, isError: Boolean(res.isError) };
		} catch (err) {
			if (err instanceof Error && err.message === WRITE_DENIED) {
				// The user refused or cancelled: the gateway is never called.
				return {
					output: JSON.stringify({
						ok: false,
						publish_cancelled_by_user: true,
						source_path: preview.safeSource,
						page_slug: preview.pageSlug,
						visibility: "public",
					}),
					isError: true,
				};
			}
			throw err;
		}
	}

	async function executeAxToolChecked(
		tool: string,
		toolArgs: Record<string, unknown>,
	): Promise<{ output: string; isError: boolean }> {
		if (tool === "skill_ax_page_publish") {
			return executePagePublishChecked(toolArgs);
		}
		if (AX_WRITE_TOOLS.has(tool)) {
			// Do NOT acquire outer WRITE_LOCK here: executeAxTool / ax-store.ts
			// already serializes OPFS writes via withAxWriteLock("naia-ax-opfs-write").
			// Acquiring the same non-reentrant Web Lock twice causes a permanent deadlock.
			const res = await runApprovedAction(
				{ scope: "ax", path: tool },
				{ content: JSON.stringify(toolArgs) },
				() => executeAxTool(tool, toolArgs, { fs }),
			);
			return { output: res.output, isError: Boolean(res.isError) };
		}
		const res = await executeAxTool(tool, toolArgs, { fs });
		return { output: res.output, isError: Boolean(res.isError) };
	}

	async function executeBgmBridge(
		toolArgs: Record<string, unknown>,
	): Promise<{ output: string; isError: boolean }> {
		try {
			const output = await executeBgm(toolArgs);
			return parseBgmToolOutput(output);
		} catch (error) {
			return {
				output: error instanceof Error ? error.message : String(error),
				isError: true,
			};
		}
	}

	async function executeOpenAppBridge(
		toolArgs: Record<string, unknown>,
	): Promise<{ output: string; isError: boolean }> {
		try {
			const output = await executeOpenApp(toolArgs);
			return parseBgmToolOutput(output);
		} catch (error) {
			return {
				output: error instanceof Error ? error.message : String(error),
				isError: true,
			};
		}
	}

	async function executeRegisteredAppTool(
		found: { app: AppDescriptor; tool: NaiaTool },
		toolArgs: Record<string, unknown>,
	): Promise<{ output: string; isError: boolean }> {
		const parameterError = validateAppToolParameters(found.tool, toolArgs);
		if (parameterError) {
			return { output: parameterError, isError: true };
		}
		if (found.tool.tier === 3) {
			throw new Error(WRITE_DENIED);
		}
		const runDispatch = async (): Promise<{
			output: string;
			isError: boolean;
		}> => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				const output = await Promise.race([
					Promise.resolve().then(() =>
						dispatchAppTool(found.app, found.tool, toolArgs),
					),
					new Promise<never>((_, reject) => {
						timer = setTimeout(() => {
							reject(
								new Error(
									`App tool "${found.tool.name}" timed out after ${appToolTimeoutMs}ms`,
								),
							);
						}, appToolTimeoutMs);
					}),
				]);
				return { output: String(output ?? "ok"), isError: false };
			} catch (error) {
				return {
					output: error instanceof Error ? error.message : String(error),
					isError: true,
				};
			} finally {
				if (timer !== undefined) clearTimeout(timer);
			}
		};
		if (found.tool.tier === 2) {
			return runApprovedAction(
				{ scope: "app", path: `${found.app.id}/${found.tool.name}` },
				{ content: JSON.stringify(toolArgs) },
				runDispatch,
				APP_WRITE_LOCK,
			);
		}
		return runDispatch();
	}

	async function runApprovedAction<T>(
		change: WorkspaceChange,
		payload: { content: string } | { base64: string },
		action: () => Promise<T>,
		lockName?: string,
	): Promise<T> {
		const approval = await authorizeWrite?.(change, payload);
		if (!approval) throw new Error(WRITE_DENIED);
		const run = async (): Promise<T> => {
			if (deps.signal?.aborted || (approval !== true && approval.aborted)) {
				throw new Error(WRITE_DENIED);
			}
			return action();
		};
		return lockName ? withLock(lockName, run) : run();
	}

	async function runApprovedWrite<T>(
		change: WorkspaceChange,
		payload: { content: string } | { base64: string },
		action: () => Promise<T>,
		shouldNotify = false,
	): Promise<T> {
		const approval = await authorizeWrite?.(change, payload);
		if (!approval) throw new Error(WRITE_DENIED);
		return withLock(WRITE_LOCK, async () => {
			if (deps.signal?.aborted || (approval !== true && approval.aborted)) {
				throw new Error(WRITE_DENIED);
			}
			const result = await action();
			if (shouldNotify) {
				try {
					notify(change);
				} catch {
					// A failed notification cannot roll back the completed write.
				}
			}
			return result;
		});
	}

	return async (request: unknown): Promise<WorkspaceResult> => {
		if (!request || typeof request !== "object") {
			throw new Error(INVALID_REQUEST);
		}
		const rec = request as Record<string, unknown>;
		const { operation, path, encoding, text, content, base64 } = rec;

		switch (operation) {
			case "skill_list":
				return { skills: await listAdkSkills(fs) };
			case "skill_read": {
				const target =
					typeof rec.name === "string"
						? rec.name
						: typeof path === "string"
							? path
							: null;
				if (target === null) throw new Error(INVALID_REQUEST);
				return { skill: await readAdkSkill(target, fs) };
			}
			case "ax_tool": {
				const tool = rec.tool;
				if (typeof tool !== "string") {
					throw new Error(INVALID_REQUEST);
				}
				const toolArgs = parseToolArgs(rec.args);
				if (AX_TOOL_NAME_SET.has(tool)) {
					return executeAxToolChecked(tool, toolArgs);
				}
				if (tool === SKILL_YOUTUBE_BGM.name) {
					return executeBgmBridge(toolArgs);
				}
				if (tool === SKILL_OPEN_APP.name) {
					return executeOpenAppBridge(toolArgs);
				}
				const registeredAppTool = findRegisteredAppTool(registry, tool);
				if (registeredAppTool) {
					return executeRegisteredAppTool(registeredAppTool, toolArgs);
				}
				throw new Error(INVALID_REQUEST);
			}
			case "app_tool": {
				const tool = rec.tool;
				if (typeof tool !== "string") {
					throw new Error(INVALID_REQUEST);
				}
				const toolArgs = parseToolArgs(rec.args);
				if (tool === SKILL_YOUTUBE_BGM.name) {
					return executeBgmBridge(toolArgs);
				}
				if (tool === SKILL_OPEN_APP.name) {
					return executeOpenAppBridge(toolArgs);
				}
				const registeredAppTool = findRegisteredAppTool(registry, tool);
				if (registeredAppTool) {
					return executeRegisteredAppTool(registeredAppTool, toolArgs);
				}
				if (AX_TOOL_NAME_SET.has(tool)) {
					return executeAxToolChecked(tool, toolArgs);
				}
				throw new Error(INVALID_REQUEST);
			}
			case "appstore_tool": {
				const tool = rec.tool;
				if (typeof tool !== "string" || !APPSTORE_TOOL_NAME_SET.has(tool)) {
					throw new Error(INVALID_REQUEST);
				}
				const rawArgs = rec.args;
				if (
					rawArgs !== undefined &&
					(typeof rawArgs !== "object" ||
						rawArgs === null ||
						Array.isArray(rawArgs))
				) {
					throw new Error(INVALID_REQUEST);
				}
				const toolArgs = (rawArgs as Record<string, unknown> | undefined) ?? {};
				if (APPSTORE_WRITE_TOOL_NAMES.has(tool)) {
					const res = await runApprovedAction(
						{ scope: "appstore", path: tool },
						{ content: JSON.stringify(toolArgs) },
						() => executeAppStoreTool(tool, toolArgs, deps.appStoreDeps),
						APP_WRITE_LOCK,
					);
					return { output: res.output, isError: Boolean(res.isError) };
				}
				const res = await executeAppStoreTool(tool, toolArgs, deps.appStoreDeps);
				return { output: res.output, isError: Boolean(res.isError) };
			}
			case "submit_bug_report": {
				const summary =
					typeof rec.summary === "string" && rec.summary.trim().length > 0
						? rec.summary.trim()
						: "User requested bug report";
				const { requestBugReportWithConsent } = await import(
					"../diagnostics/bug-report-bus"
				);
				const result = await requestBugReportWithConsent({ summary });
				return {
					output: JSON.stringify(result),
					isError: !result.ok && !result.cancelled,
				};
			}
			case "memory_list": {
				const namespace =
					typeof rec.namespace === "string" ? rec.namespace : undefined;
				return {
					facts: await listWebMemoryFacts(fs, {
						namespace: namespace?.trim() || "personal",
					}),
				};
			}
			case "memory_search": {
				if (typeof rec.query !== "string") throw new Error(INVALID_REQUEST);
				const limit = typeof rec.limit === "number" ? rec.limit : undefined;
				const namespace =
					typeof rec.namespace === "string" ? rec.namespace : undefined;
				return {
					facts: await searchWebMemoryFacts(rec.query, limit, fs, {
						namespace: namespace?.trim() || "personal",
					}),
				};
			}
			case "memory_save": {
				if (typeof rec.content !== "string") {
					throw new Error(INVALID_REQUEST);
				}
				if (!rec.content.trim()) {
					throw new Error("memory_fact_empty");
				}
				const category =
					typeof rec.category === "string" ? rec.category : undefined;
				const source = typeof rec.source === "string" ? rec.source : undefined;
				const namespace =
					typeof rec.namespace === "string" ? rec.namespace : undefined;
				const fact = await runApprovedWrite(
					{ scope: "memory", path: "naia-settings/memory-facts.json" },
					{
						content: JSON.stringify({
							content: rec.content,
							category,
							source,
							namespace,
						}),
					},
					() =>
						saveWebMemoryFact(
							{ content: rec.content as string, category, source, namespace },
							fs,
						),
				);
				return { fact };
			}
			case "memory_delete": {
				if (typeof rec.id !== "string" || !rec.id.trim()) {
					throw new Error(INVALID_REQUEST);
				}
				const id = rec.id.trim();
				const deleted = await runApprovedWrite(
					{ scope: "memory", path: `naia-settings/memory-facts.json#${id}` },
					{ content: JSON.stringify({ id }) },
					() => deleteWebMemoryFact(id, fs),
				);
				return { deleted };
			}
			case "kb_sources":
				return { sources: await listWorkspaceKbSources(fs) };
			case "kb_search": {
				if (typeof rec.query !== "string") throw new Error(INVALID_REQUEST);
				const scope = typeof rec.scope === "string" ? rec.scope : undefined;
				const limit = typeof rec.limit === "number" ? rec.limit : undefined;
				return searchWorkspaceKb({ query: rec.query, scope, limit }, fs);
			}
			case "kb_compile": {
				const scope = typeof rec.scope === "string" ? rec.scope : undefined;
				const scopeLabel = scope ?? "workspace";
				return runApprovedWrite(
					{
						scope: "kb",
						path: `naia-settings/knowledge/${scopeLabel}/kb.json`,
					},
					{ content: JSON.stringify({ scope: scopeLabel }) },
					() => compileWorkspaceKb({ scope }, fs),
				);
			}
			case "system_info": {
				const nav = typeof navigator !== "undefined" ? navigator : undefined;
				let usageBytes: number | null = null;
				let quotaBytes: number | null = null;
				let availableBytes: number | null = null;
				let persisted: boolean | null = null;
				try {
					const est = await nav?.storage?.estimate?.();
					if (typeof est?.usage === "number") usageBytes = est.usage;
					if (typeof est?.quota === "number") quotaBytes = est.quota;
					if (usageBytes !== null && quotaBytes !== null) {
						availableBytes = Math.max(0, quotaBytes - usageBytes);
					}
				} catch {
					// Ignore estimate errors in restricted contexts.
				}
				try {
					if (typeof nav?.storage?.persisted === "function") {
						persisted = await nav.storage.persisted();
					}
				} catch {
					// Ignore persisted query errors.
				}
				const navExt = nav as
					| (Navigator & { deviceMemory?: unknown; gpu?: unknown })
					| undefined;
				return {
					platform: nav?.platform ?? "web",
					userAgent: nav?.userAgent ?? "",
					hardwareConcurrency:
						typeof nav?.hardwareConcurrency === "number"
							? nav.hardwareConcurrency
							: null,
					deviceMemory:
						typeof navExt?.deviceMemory === "number"
							? navExt.deviceMemory
							: null,
					webgpuAvailable: Boolean(navExt?.gpu),
					storage: {
						usageBytes,
						quotaBytes,
						availableBytes,
						persisted,
					},
					conversationsDir: resolveWebConversationsDir(),
				};
			}
			case "web_search": {
				if (typeof rec.query !== "string" || !rec.query.trim()) {
					throw new Error(INVALID_REQUEST);
				}
				const query = rec.query.trim();
				const limit =
					typeof rec.limit === "number" && Number.isFinite(rec.limit)
						? Math.max(1, Math.min(20, Math.floor(rec.limit)))
						: 5;
				const endpoint =
					deps.webSearchUrl?.trim() || `${LAB_GATEWAY_URL}/v1/web-search`;
				const fetcher = deps.fetch ?? globalThis.fetch;
				if (typeof fetcher !== "function") {
					return { results: [], source: endpoint, error: "fetch_unavailable" };
				}
				try {
					const url = `${endpoint}?q=${encodeURIComponent(query)}&limit=${limit}`;
					const apiKey = resolveWebSearchApiKey(deps.apiKey);
					const headers: Record<string, string> = {
						Accept: "application/json",
					};
					if (apiKey) {
						headers.Authorization = `Bearer ${apiKey}`;
					}
					const res = await fetcher(url, {
						method: "GET",
						headers,
					});
					if (!res.ok) {
						return {
							results: [],
							source: endpoint,
							error: `http_${res.status}`,
						};
					}
					const body = (await res.json()) as {
						results?: unknown;
						items?: unknown;
					};
					const rawList = Array.isArray(body?.results)
						? body.results
						: Array.isArray(body?.items)
							? body.items
							: [];
					const results: WorkspaceWebSearchHit[] = rawList
						.slice(0, limit)
						.filter(
							(item): item is Record<string, unknown> =>
								Boolean(item) && typeof item === "object",
						)
						.map((item) => ({
							title: typeof item.title === "string" ? item.title : "",
							url: typeof item.url === "string" ? item.url : "",
							...(typeof item.snippet === "string"
								? { snippet: item.snippet }
								: typeof item.description === "string"
									? { snippet: item.description }
									: {}),
						}))
						.filter((item) => item.title.length > 0 || item.url.length > 0);
					return { results, source: endpoint };
				} catch (error) {
					return {
						results: [],
						source: endpoint,
						error: error instanceof Error ? error.message : String(error),
					};
				}
			}
			case "web_fetch": {
				const fetcher = deps.fetch ?? globalThis.fetch;
				return executeWebFetch({
					url: rec.url,
					maxChars: rec.maxChars,
					webFetchUrl: deps.webFetchUrl,
					fetchFn: fetcher,
					signal: deps.signal,
				});
			}
			case "terminal_exec": {
				return scheduleTerminalExec(() =>
					executeTerminalExec({
						command: rec.command,
						cwd: rec.cwd,
						timeoutMs: rec.timeoutMs ?? deps.terminalTimeoutMs,
						signal: deps.signal,
						run: runTerminalExec,
						onEvent: logTerminalExec,
					}),
				);
			}
			default:
				break;
		}

		if (typeof path !== "string") throw new Error(INVALID_REQUEST);
		if (
			// biome-ignore lint/suspicious/noControlCharactersInRegex: Reject control characters at the guest path boundary.
			/[\x00-\x1f\x7f]/.test(path) ||
			path.split("/").some((part) => part.startsWith("."))
		) {
			throw new Error("vivari_mount_denied");
		}

		switch (operation) {
			case "list":
				return {
					entries: (await host.list(path)).filter(
						(name) => !name.startsWith("."),
					),
				};
			case "read": {
				if (
					encoding !== undefined &&
					encoding !== "utf8" &&
					encoding !== "base64"
				) {
					throw new Error(INVALID_REQUEST);
				}
				const bytes = await host.readBytes(path);
				if (bytes !== null && bytes.length > MAX_FILE_BYTES) {
					throw new Error(FILE_TOO_LARGE);
				}
				if (encoding === "utf8") {
					return {
						text: bytes === null ? null : new TextDecoder().decode(bytes),
					};
				}
				const encodedBase64 = bytes === null ? null : encodeBase64(bytes);
				if (encoding === "base64" || !isWorkspaceTextPath(path)) {
					return { base64: encodedBase64 };
				}
				return {
					base64: encodedBase64,
					text: bytes === null ? null : new TextDecoder().decode(bytes),
				};
			}
			case "write": {
				const resolvedHostPath = resolveVivariMountPath(path);
				const textPayload =
					typeof text === "string" &&
					content === undefined &&
					base64 === undefined
						? text
						: typeof content === "string" &&
								text === undefined &&
								base64 === undefined
							? content
							: undefined;
				let bytes: Uint8Array;
				if (textPayload !== undefined) {
					if (textPayload.length > MAX_FILE_BYTES) {
						throw new Error(FILE_TOO_LARGE);
					}
					bytes = new TextEncoder().encode(textPayload);
				} else if (
					typeof base64 === "string" &&
					text === undefined &&
					content === undefined
				) {
					bytes = decodeBase64(base64);
				} else {
					throw new Error(INVALID_REQUEST);
				}
				if (bytes.length > MAX_FILE_BYTES) throw new Error(FILE_TOO_LARGE);
				const relHostPath = resolvedHostPath.startsWith(`${WEB_ADK_OPFS_DIR}/`)
					? resolvedHostPath.slice(WEB_ADK_OPFS_DIR.length + 1)
					: resolvedHostPath;
				const relParts = relHostPath.split("/");
				const scope =
					relParts[0] === "work" && relParts.length >= 2
						? `work/${relParts[1]}`
						: relParts[0] || "work";
				const change = { scope, path: relHostPath };
				await runApprovedWrite(
					change,
					textPayload !== undefined
						? { content: textPayload }
						: { base64: encodeBase64(bytes) },
					() => host.write(path, bytes),
					true,
				);
				return { bytes: bytes.length };
			}
			default:
				throw new Error(INVALID_REQUEST);
		}
	};
}

/** Consume only host callbacks from the guest's stdout. Other frames stay with Codex. */
export function createVivariWorkspaceDispatcher(deps: WorkspaceRpcDeps = {}) {
	const handle = createVivariWorkspaceHandler(deps);
	return async (
		frame: VivariWorkspaceFrame,
	): Promise<WorkspaceResponse | undefined> => {
		if (frame.id !== undefined || frame.method !== WORKSPACE_REQUEST) return;
		const { id, request } = frame.params ?? {};
		if (typeof id !== "string" || !/^workspace-[1-9][0-9]*$/.test(id)) return;
		try {
			return {
				method: "guest/workspaceResult",
				params: { id, result: await handle(request) },
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : "";
			const code = message.startsWith("vivari_mount_denied")
				? "vivari_mount_denied"
				: message === INVALID_REQUEST ||
						message === FILE_TOO_LARGE ||
						message === WRITE_DENIED ||
						message === "memory_fact_empty" ||
						message === "memory_fact_too_large" ||
						message === "invalid_memory_namespace" ||
						message === "memory_store_corrupt" ||
						message === "invalid_kb_scope"
					? message
					: "vivari_workspace_io_failed";
			return { method: "guest/workspaceResult", params: { id, error: code } };
		}
	};
}

import type { CodexAppServerLike, CodexEvent } from "./vivari-codex-engine";
import type { VerifiedGuestAssets } from "./vivari-guest-assets";
import {
	createVivariCodexResponsesRelay,
	dispatchVivariCodexResponses,
} from "./vivari-codex-responses";
import {
	createVivariWorkspaceDispatcher,
	type VivariWorkspaceWriteApproval,
} from "./vivari-workspace-rpc";

export interface GuestProcessLike {
	stdout: {
		getReader(): { read(): Promise<{ done: boolean; value?: string }> };
	};
	input: { getWriter(): { write(chunk: string): Promise<unknown> | unknown } };
	exit: Promise<number>;
}

export interface GuestVmLike {
	fs: { writeFile(path: string, data: Uint8Array | string): Promise<unknown> };
	spawn(
		command: string,
		args: string[],
		options?: { cwd?: string },
	): Promise<GuestProcessLike>;
	teardown?: () => unknown;
}

export interface VivariGuestAppServerDeps {
	token: string;
	assets: VerifiedGuestAssets;
	getVm: () => Promise<GuestVmLike>;
	isolated: () => boolean;
	gateway: string;
	onGuestReady?: (pid: number) => void;
	authorizeWorkspaceWrite?: VivariWorkspaceWriteApproval;
}

const GUEST_DIR = "/tmp/codex";
const GUEST_ENTRY = `${GUEST_DIR}/guest.mjs`;

interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

interface GuestFrame {
	id?: number | string | null;
	method?: string;
	params?: Record<string, unknown>;
	result?: unknown;
	error?: { code?: string; message?: string };
}

const PATH_KEYS = ["path", "filePath", "docPath", "outputPath", "targetPath"] as const;
const CONTENT_KEYS = ["content", "markdown", "text"] as const;
const SUMMARY_KEYS = ["title", "query", "command"] as const;

function asPlainObject(value: unknown): Record<string, unknown> | null {
	if (value && typeof value === "object" && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	if (typeof value === "string" && value.trim().startsWith("{")) {
		try {
			const parsed = JSON.parse(value);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			return null;
		}
	}
	return null;
}

function formatByteSize(bytes: number): string {
	if (bytes < 1024) return `${bytes}B`;
	return `${(bytes / 1024).toFixed(1)}KB`;
}

function truncateSummary(text: string, maxLen = 80): string {
	const normalized = text.replace(/\s+/g, " ").trim();
	if (normalized.length <= maxLen) return normalized;
	return `${normalized.slice(0, Math.max(0, maxLen - 1))}…`;
}

function extractWorkspaceToolInfo(wsReq: Record<string, unknown> | null): {
	detail?: string;
	args: Record<string, unknown>;
} {
	if (!wsReq) return { args: {} };
	const sources: Record<string, unknown>[] = [wsReq];
	for (const nestedKey of ["arguments", "input", "params", "args"] as const) {
		const nested = asPlainObject(wsReq[nestedKey]);
		if (nested) sources.push(nested);
	}

	let foundPath: string | undefined;
	let foundBytes: number | undefined;
	let foundSummary: string | undefined;

	for (const src of sources) {
		if (!foundPath) {
			for (const key of PATH_KEYS) {
				const v = src[key];
				if (typeof v === "string" && v.trim()) {
					foundPath = v.trim();
					break;
				}
			}
		}
		if (foundBytes === undefined) {
			for (const key of CONTENT_KEYS) {
				const v = src[key];
				if (typeof v === "string") {
					foundBytes = new TextEncoder().encode(v).byteLength;
					break;
				}
			}
		}
		if (!foundSummary) {
			for (const key of SUMMARY_KEYS) {
				const v = src[key];
				if (typeof v === "string" && v.trim()) {
					foundSummary = truncateSummary(v, 80);
					break;
				}
			}
		}
	}

	const args: Record<string, unknown> = {
		...(typeof wsReq.operation === "string" ? { operation: wsReq.operation } : {}),
		...(foundPath ? { path: foundPath } : {}),
		...(foundBytes !== undefined ? { bytes: foundBytes } : {}),
		...(foundSummary ? { summary: foundSummary } : {}),
	};

	let detail: string | undefined;
	if (foundPath) {
		detail =
			foundBytes !== undefined
				? `${foundPath} (${formatByteSize(foundBytes)})`
				: foundPath;
	} else if (foundSummary) {
		detail = foundSummary;
	}

	return { detail, args };
}

export function createVivariGuestAppServer(
	deps: VivariGuestAppServerDeps,
): CodexAppServerLike {
	const workspace = new AbortController();
	let authorizeWorkspaceWrite = deps.authorizeWorkspaceWrite;
	const dispatchWorkspace = createVivariWorkspaceDispatcher({
		authorizeWrite: (change, payload) =>
			authorizeWorkspaceWrite?.(change, payload) ?? Promise.resolve(true),
		signal: workspace.signal,
		apiKey: deps.token,
	});
	let handler: ((event: CodexEvent) => void) | null = null;
	const relay = createVivariCodexResponsesRelay({
		token: deps.token,
		gateway: deps.gateway,
		onRequest: (requestId) => handler?.({
			method: "guest/gatewayRequest", params: { requestId },
		}),
		onUnauthorized: () => handler?.({
			method: "guest/gatewayUnauthorized", params: {},
		}),
	});
	const dispatchResponses = dispatchVivariCodexResponses({
		post: relay.post,
		async send(frame) {
			if (!closed) await write?.(`${JSON.stringify(frame)}\n`);
		},
	});
	let closed = false;
	let sessionBaseInstructions: string | null = null;
	let sessionDeveloperInstructions: string | null = null;
	let nextId = 0;
	let booted: Promise<void> | null = null;
	let write: ((chunk: string) => Promise<unknown> | unknown) | null = null;
	let vm: GuestVmLike | null = null;
	let processExit: Promise<number> | null = null;
	let exited = false;
	const pending = new Map<number, Pending>();
	let readyResolve: () => void = () => {};
	let readyReject: (error: Error) => void = () => {};
	const ready = new Promise<void>((resolve, reject) => {
		readyResolve = resolve;
		readyReject = reject;
	});
	ready.catch(() => undefined);

	function failAll(error: Error): void {
		const waiting = [...pending.values()];
		pending.clear();
		for (const entry of waiting) entry.reject(error);
		readyReject(error);
	}

	function guestExited(): void {
		if (exited) return;
		exited = true;
		relay.revoke();
		workspace.abort();
		failAll(new Error("vivari_codex_guest_exited"));
		if (!closed) {
			handler?.({ method: "guest/exited", params: {} });
		}
	}

	function dispatch(frame: GuestFrame): void {
		if (frame.id === undefined &&
			(frame.method === "guest/responses" || frame.method === "guest/responsesAbort")) {
			if (!closed) void dispatchResponses(frame).catch(() =>
				failAll(new Error("vivari_codex_guest_exited")));
			return;
		}
		if (frame.id === undefined && frame.method === "guest/workspace") {
			if (!closed) {
				const wsId =
					typeof frame.params?.id === "string" ? frame.params.id : undefined;
				const wsReq =
					frame.params?.request &&
					typeof frame.params.request === "object" &&
					!Array.isArray(frame.params.request)
						? (frame.params.request as Record<string, unknown>)
						: null;
				const wsToolName =
					typeof wsReq?.tool === "string" && wsReq.tool.trim()
						? wsReq.tool.trim()
						: typeof wsReq?.operation === "string" && wsReq.operation.trim()
							? wsReq.operation.trim()
							: "workspace";
				const { detail: wsDetail, args: wsToolArgs } =
					extractWorkspaceToolInfo(wsReq);
				let toolEnded = false;
				const emitToolEnd = (success: boolean) => {
					if (!wsId || toolEnded) return;
					toolEnded = true;
					handler?.({
						method: "guest/toolEnd",
						params: {
							toolCallId: wsId,
							toolName: wsToolName,
							success,
						},
					});
				};
				if (wsId) {
					handler?.({
						method: "guest/toolStart",
						params: {
							toolCallId: wsId,
							toolName: wsToolName,
							...(wsDetail ? { detail: wsDetail } : {}),
							args: wsToolArgs,
						},
					});
				}
				void dispatchWorkspace(frame)
					.then((response) => {
						if (!response || closed || exited) {
							emitToolEnd(false);
							return;
						}
						const wsSuccess =
							!("error" in response.params) &&
							!(
								"result" in response.params &&
								response.params.result &&
								typeof response.params.result === "object" &&
								"isError" in response.params.result &&
								(response.params.result as { isError?: unknown }).isError === true
							);
						emitToolEnd(wsSuccess);
						handler?.({ method: "guest/workspaceUsed", params: {} });
						return write?.(`${JSON.stringify(response)}\n`);
					})
					.catch(() => {
						emitToolEnd(false);
						failAll(new Error("vivari_codex_guest_exited"));
					});
			}
			return;
		}
		if (frame.method === "guest/ready" && frame.id === undefined) {
			const pid = frame.params?.pid;
			if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0) deps.onGuestReady?.(pid);
			readyResolve();
			return;
		}
		if (frame.id === undefined) {
			if (frame.method) {
				handler?.({ method: frame.method, params: frame.params ?? {} });
			}
			return;
		}
		if (frame.id === null) {
			if (frame.error) {
				handler?.({
					method: "guest/error",
					params: {
						code: frame.error.code ?? "guest_error",
						message: frame.error.message ?? "",
					},
				});
			}
			return;
		}
		const entry = pending.get(Number(frame.id));
		if (!entry) return;
		pending.delete(Number(frame.id));
		if (frame.error) {
			entry.reject(
				new Error(
					`${frame.error.code ?? "guest_error"}: ${frame.error.message ?? ""}`,
				),
			);
		} else {
			entry.resolve(frame.result);
		}
	}

	function teardown(): void {
		try {
			vm?.teardown?.();
		} catch {
			// Already torn down.
		}
	}

	async function pump(reader: {
		read(): Promise<{ done: boolean; value?: string }>;
	}): Promise<void> {
		let buffer = "";
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			buffer += chunk.value ?? "";
			let newline = buffer.indexOf("\n");
			while (newline >= 0) {
				const line = buffer.slice(0, newline).trim();
				buffer = buffer.slice(newline + 1);
				newline = buffer.indexOf("\n");
				if (!line) continue;
				try {
					dispatch(JSON.parse(line) as GuestFrame);
				} catch {
					handler?.({
						method: "guest/error",
						params: { code: "invalid_frame" },
					});
				}
			}
		}
		guestExited();
	}

	function send(method: string, params: Record<string, unknown>): Promise<unknown> {
		if (!write) return Promise.reject(new Error("vivari_codex_guest_exited"));
		nextId += 1;
		const id = nextId;
		const result = new Promise<unknown>((resolve, reject) => {
			pending.set(id, { resolve, reject });
		});
		const framed = `${JSON.stringify({ id, method, params })}\n`;
		Promise.resolve(write(framed)).catch((error) => {
			const entry = pending.get(id);
			if (!entry) return;
			pending.delete(id);
			entry.reject(error instanceof Error ? error : new Error(String(error)));
		});
		return result;
	}

	async function boot(): Promise<void> {
		if (!deps.isolated()) throw new Error("vivari_codex_isolation_required");
		vm = await deps.getVm();
		await vm.fs.writeFile(GUEST_ENTRY, deps.assets.guest);
		await vm.fs.writeFile(
			`${GUEST_DIR}/codex_wasm_harness.js`,
			deps.assets.harnessJs,
		);
		await vm.fs.writeFile(
			`${GUEST_DIR}/codex_wasm_harness_bg.wasm`,
			deps.assets.harnessWasm,
		);
		const proc = await vm.spawn("node", [GUEST_ENTRY], { cwd: GUEST_DIR });
		processExit = proc.exit;
		const writer = proc.input.getWriter();
		write = (chunk) => writer.write(chunk);
		void pump(proc.stdout.getReader()).catch(guestExited);
		void proc.exit.then(guestExited, guestExited);
		await ready;
		if (closed) throw new Error("vivari_codex_server_closed");
		await send("guest/initialize", { transport: "stdio-responses-v1" });
	}

	async function shutdown(): Promise<void> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const deadline = new Promise<void>((resolve) => {
			timer = setTimeout(resolve, 5000);
		});
		try {
			await Promise.race([
				deadline,
				(async () => {
					if (!exited) await send("guest/shutdown", {});
					await processExit;
				})(),
			]);
		} catch {
			// Guest already gone.
		} finally {
			clearTimeout(timer);
			teardown();
		}
	}

	return {
		async request(req) {
			if (closed) throw new Error("vivari_codex_server_closed");
			booted ??= boot();
			await booted;
			if (closed) throw new Error("vivari_codex_server_closed");
			const defaultDeveloperInstructions = [
				"For student files, use only the exec tool with text(await workspace({...})) (never tools.shell_command or apply_patch).",
				'The workspace argument must be one strict JSON object with double-quoted keys, e.g. text(await workspace({"operation":"write","path":"/workspace/docs/memo.md","text":"..."})).',
				'For long HTML/MD files under work/..., prefer skill_ax_doc_write or bind a static literal first (const html = `...`; text(await workspace({"operation":"write","path":"/workspace/work/pages/demo/index.html","text":html}))), escaping \\${ inside <script> backtick strings.',
				"Use list on /workspace/docs or /workspace/vibe, read with encoding utf8 for text, and write with a text field.",
				"Calling workspace with operation write automatically opens the shell approval modal for the user.",
			].join(" ");
			const params =
				req.method === "thread/start"
					? {
							cwd: "/workspace",
							...(sessionBaseInstructions
								? { baseInstructions: sessionBaseInstructions }
								: {}),
							developerInstructions:
								sessionDeveloperInstructions ?? defaultDeveloperInstructions,
							...(req.params ?? {}),
							ephemeral: true,
						}
					: req.method === "turn/start"
						? {
								sandboxPolicy: {
									type: "dangerFullAccess",
								},
								approvalPolicy: "never",
								...(req.params ?? {}),
							}
						: (req.params ?? {});
			return send(req.method, params);
		},
		setEventHandler(next) {
			handler = next;
		},
		setSessionOptions(options) {
			const instructions = (
				options as {
					instructions?: { base?: unknown; developer?: unknown };
				} | null
			)?.instructions;
			if (instructions && "base" in instructions) {
				sessionBaseInstructions =
					typeof instructions.base === "string" &&
					instructions.base.trim().length > 0
						? instructions.base
						: null;
			}
			const developer = instructions?.developer;
			if (typeof developer === "string" && developer.trim().length > 0) {
				sessionDeveloperInstructions = developer;
			}
		},
		set_code_executor() {},
		setWorkspaceWriteApproval(authorize) {
			authorizeWorkspaceWrite = authorize;
		},
		revokeSession() {
			relay.revoke();
			workspace.abort();
		},
		free() {
			if (closed) return;
			closed = true;
			relay.revoke();
			workspace.abort();
			const started = booted;
			if (!started) return;
			void started.then(shutdown, teardown);
		},
	};
}

import { createVivariMountHost } from "./vivari-mount";
import type { WebFs } from "./web-fs";

export const WEB_FETCH_DEFAULT_PATH = "/api/tools/web-fetch";
export const WEB_FETCH_DEFAULT_MAX_CHARS = 12000;
export const WEB_FETCH_MAX_CHARS_LIMIT = 24000;

export const TERMINAL_EXEC_DEFAULT_TIMEOUT_MS = 30000;
export const TERMINAL_EXEC_MAX_TIMEOUT_MS = 60000;
export const TERMINAL_EXEC_MAX_OUTPUT_BYTES = 64 * 1024;

const INVALID_REQUEST = "vivari_workspace_invalid_request";
const MOUNT_DENIED = "vivari_mount_denied";

export interface TerminalWriteApproval {
	(
		change: { scope: string; path: string },
		payload: { content: string } | { base64: string },
	): Promise<boolean | AbortSignal>;
}

export interface WebFetchResult {
	ok: boolean;
	url: string;
	finalUrl?: string;
	status?: number;
	contentType?: string;
	title?: string;
	text?: string;
	truncated?: boolean;
	untrusted: true;
	source: "external_web";
	error?: string;
}

export interface TerminalExecRunOptions {
	cwd: string;
	signal: AbortSignal;
}

export interface TerminalExecRunResult {
	output: string;
	isError?: boolean;
	cwd?: string;
}

export interface TerminalExecEvent {
	phase: "start" | "complete";
	command: string;
	cwd: string;
	timestamp: number;
	durationMs?: number;
	isError?: boolean;
	truncated?: boolean;
}

export interface TerminalExecResult {
	output: string;
	isError: boolean;
	cwd: string;
	durationMs: number;
	truncated: boolean;
}

export function normalizeTerminalWorkspacePath(
	rawPath: string,
	cwd: string,
): { ok: true; path: string } | { ok: false; error: string } {
	const trimmed = rawPath.trim();
	if (trimmed.includes("\\") || trimmed.includes("\0")) {
		return { ok: false, error: `Invalid path: ${trimmed}` };
	}
	if (!trimmed || trimmed === "~") {
		return { ok: true, path: "/workspace" };
	}
	const combined = trimmed.startsWith("/")
		? trimmed
		: `${cwd.replace(/\/+$/, "")}/${trimmed}`;
	const rawSegments = combined.split("/");
	const resolved: string[] = [];
	for (const seg of rawSegments) {
		if (!seg || seg === ".") continue;
		if (seg === "..") {
			if (resolved.length === 0) {
				return {
					ok: false,
					error: `Path escapes /workspace: ${trimmed}`,
				};
			}
			resolved.pop();
			continue;
		}
		resolved.push(seg);
	}
	const normalized = `/${resolved.join("/")}`;
	if (normalized !== "/workspace" && !normalized.startsWith("/workspace/")) {
		return {
			ok: false,
			error: `Path must stay within /workspace: ${trimmed}`,
		};
	}
	return { ok: true, path: normalized };
}

export function resolveTerminalGuestPath(rawPath: string, cwd: string): string {
	const trimmed = rawPath.trim();
	if (!trimmed || trimmed === ".") return cwd;
	const normalized = normalizeTerminalWorkspacePath(trimmed, cwd);
	if (normalized.ok) return normalized.path;
	if (trimmed.startsWith("/")) return trimmed;
	const base = cwd.endsWith("/") ? cwd.slice(0, -1) : cwd;
	return `${base}/${trimmed}`;
}

export function resolveTerminalExecCwd(cwd: unknown): string {
	if (cwd === undefined || cwd === null || cwd === "") return "/workspace";
	if (typeof cwd !== "string") throw new Error(INVALID_REQUEST);
	const normalized = normalizeTerminalWorkspacePath(cwd, "/workspace");
	if (!normalized.ok) throw new Error(`${MOUNT_DENIED}:${cwd.trim()}`);
	return normalized.path;
}

export function clampTerminalExecTimeout(value: unknown): number {
	if (value === undefined || value === null) return TERMINAL_EXEC_DEFAULT_TIMEOUT_MS;
	const num = typeof value === "string" ? Number(value) : value;
	if (typeof num !== "number" || !Number.isFinite(num)) {
		throw new Error(INVALID_REQUEST);
	}
	return Math.min(
		TERMINAL_EXEC_MAX_TIMEOUT_MS,
		Math.max(1, Math.floor(num)),
	);
}

export function parseWebFetchRequest(input: {
	url?: unknown;
	maxChars?: unknown;
}): { url: string; maxChars: number } {
	const { url, maxChars } = input;
	if (typeof url !== "string" || !url.trim()) {
		throw new Error(INVALID_REQUEST);
	}
	let protocol = "";
	try {
		protocol = new URL(url.trim()).protocol.toLowerCase();
	} catch {
		throw new Error(INVALID_REQUEST);
	}
	if (protocol !== "http:" && protocol !== "https:") {
		throw new Error(INVALID_REQUEST);
	}
	if (maxChars === undefined || maxChars === null) {
		return { url: url.trim(), maxChars: WEB_FETCH_DEFAULT_MAX_CHARS };
	}
	const num = typeof maxChars === "string" ? Number(maxChars) : maxChars;
	if (
		typeof num !== "number" ||
		!Number.isFinite(num) ||
		Math.floor(num) !== num ||
		num < 1 ||
		num > WEB_FETCH_MAX_CHARS_LIMIT
	) {
		throw new Error(INVALID_REQUEST);
	}
	return { url: url.trim(), maxChars: num };
}

export function resolveWebFetchEndpoint(configured: unknown): string {
	if (configured === undefined || configured === null || configured === "") {
		return WEB_FETCH_DEFAULT_PATH;
	}
	if (typeof configured !== "string" || !configured.startsWith("/")) {
		throw new Error(INVALID_REQUEST);
	}
	return configured;
}

export function mapWebFetchStatusToError(status: number): string {
	if (status === 401) return "login_required";
	if (status === 429) return "rate_limited";
	if (status === 400 || status === 403) return "url_blocked";
	if (status === 413) return "response_too_large";
	if (status === 415) return "unsupported_content";
	if (status === 408 || status === 504) return "fetch_timeout";
	if (status >= 500) return "upstream_unavailable";
	return "fetch_failed";
}

export const WEB_FETCH_ERROR_HINTS: Record<string, string> = {
	login_required: "Sign in and try again.",
	rate_limited: "Too many requests. Wait a bit and try again.",
	url_blocked: "The URL was blocked by the fetch policy. Check the URL.",
	response_too_large: "The page is too large. Try a smaller maxChars.",
	unsupported_content: "Only HTML and text pages are supported.",
	fetch_timeout: "The fetch timed out. Try again later.",
	upstream_unavailable: "The fetch service is unavailable. Try again later.",
	fetch_failed: "The fetch failed. Check the URL and try again.",
	fetch_unavailable: "Web fetch is unavailable in this environment.",
	fetch_aborted: "The fetch was cancelled.",
	bad_response: "The fetch service returned an unexpected response.",
};

function webFetchFail(url: string, error: string): WebFetchResult {
	return { ok: false, url, untrusted: true, source: "external_web", error };
}

function isAbortError(error: unknown): boolean {
	return (
		(error instanceof Error && error.name === "AbortError") ||
		(error instanceof Error && error.message === "fetch_aborted")
	);
}

function toSafeText(value: unknown): string {
	return typeof value === "string" ? value : "";
}

export async function executeWebFetch(deps: {
	url: unknown;
	maxChars?: unknown;
	webFetchUrl?: unknown;
	fetchFn?: typeof fetch;
	signal?: AbortSignal;
}): Promise<WebFetchResult> {
	const { url, maxChars } = parseWebFetchRequest({
		url: deps.url,
		maxChars: deps.maxChars,
	});
	const endpoint = resolveWebFetchEndpoint(deps.webFetchUrl);
	const fetcher = deps.fetchFn ?? globalThis.fetch;
	if (typeof fetcher !== "function") {
		return webFetchFail(url, "fetch_unavailable");
	}
	if (deps.signal?.aborted) {
		return webFetchFail(url, "fetch_aborted");
	}
	let res: Response;
	try {
		res = await fetcher(endpoint, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify({ url, maxChars }),
			credentials: "same-origin",
			signal: deps.signal,
		});
	} catch (error) {
		if (deps.signal?.aborted || isAbortError(error)) {
			return webFetchFail(url, "fetch_aborted");
		}
		return webFetchFail(url, "fetch_failed");
	}
	if (!res.ok) {
		return webFetchFail(url, mapWebFetchStatusToError(res.status));
	}
	let body: Record<string, unknown>;
	try {
		const parsed: unknown = await res.json();
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return webFetchFail(url, "bad_response");
		}
		body = parsed as Record<string, unknown>;
	} catch {
		return webFetchFail(url, "bad_response");
	}
	if (body.ok === false) {
		const code =
			typeof body.error === "string" && body.error
				? body.error
				: typeof body.code === "string" && body.code
					? body.code
					: mapWebFetchStatusToError(
							typeof body.status === "number" ? body.status : 502,
						);
		return { ...webFetchFail(url, code), status: typeof body.status === "number" ? body.status : undefined };
	}
	let text = toSafeText(body.text);
	let truncated = body.truncated === true;
	if (text.length > maxChars) {
		text = text.slice(0, maxChars);
		truncated = true;
	}
	const status = typeof body.status === "number" ? body.status : res.status;
	return {
		ok: true,
		url: toSafeText(body.url) || url,
		finalUrl: toSafeText(body.finalUrl) || url,
		status,
		contentType: toSafeText(body.contentType) || undefined,
		title: toSafeText(body.title) || undefined,
		text,
		truncated,
		untrusted: true,
		source: "external_web",
	};
}

export function sanitizeTerminalOutputText(text: string): string {
	return (
		text
			// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI CSI/OSC escapes from terminal output.
			.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
			// biome-ignore lint/suspicious/noControlCharactersInRegex: strip OSC hyperlink sequences from terminal output.
			.replace(/\u001b\][^\x07]*(?:\x07|\u001b\\)/g, "")
			.replace(/\r\n/g, "\n")
			// biome-ignore lint/suspicious/noControlCharactersInRegex: strip C0 controls except newline and tab.
			.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
	);
}

const SENSITIVE_VALUE_RE =
	/((?:api[_-]?key|access[_-]?token|secret|password|passwd|pwd|authorization|cookie|set-cookie|sessionid)[^\n=:]*[:=]\s*)([^\s&;,"']+)/gi;
const BEARER_TOKEN_RE = /(Bearer\s+)[A-Za-z0-9\-._~+/=]{6,}/g;

export function maskSensitiveTerminalText(text: string): string {
	return text
		.replace(BEARER_TOKEN_RE, "$1[REDACTED]")
		.replace(SENSITIVE_VALUE_RE, "$1[REDACTED]");
}

export function truncateUtf8TerminalText(
	text: string,
	maxBytes: number = TERMINAL_EXEC_MAX_OUTPUT_BYTES,
): { text: string; truncated: boolean } {
	const encoded = new TextEncoder().encode(text);
	if (encoded.byteLength <= maxBytes) return { text, truncated: false };
	let end = maxBytes;
	let decoded = "";
	while (end > 0) {
		try {
			decoded = new TextDecoder("utf-8", { fatal: true }).decode(
				encoded.subarray(0, end),
			);
			break;
		} catch {
			end -= 1;
		}
	}
	return { text: decoded, truncated: true };
}

export function createTerminalExecScheduler(): <T>(
	job: () => Promise<T>,
) => Promise<T> {
	let tail: Promise<unknown> = Promise.resolve();
	return <T>(job: () => Promise<T>): Promise<T> => {
		const run = tail.then(job, job);
		tail = run.catch(() => undefined);
		return run;
	};
}

export async function executeTerminalExec(deps: {
	command: unknown;
	cwd?: unknown;
	timeoutMs?: unknown;
	signal?: AbortSignal;
	run: (command: string, options: TerminalExecRunOptions) => Promise<TerminalExecRunResult>;
	onEvent?: (event: TerminalExecEvent) => void;
	now?: () => number;
}): Promise<TerminalExecResult> {
	if (typeof deps.command !== "string" || !deps.command.trim()) {
		throw new Error(INVALID_REQUEST);
	}
	const command = deps.command.trim();
	const cwd = resolveTerminalExecCwd(deps.cwd);
	const timeout = clampTerminalExecTimeout(deps.timeoutMs);
	const now = deps.now ?? Date.now;
	const startedAt = now();
	const logCommand =
		command.length > 200 ? `${command.slice(0, 199)}…` : command;
	deps.onEvent?.({ phase: "start", command: logCommand, cwd, timestamp: startedAt });
	if (deps.signal?.aborted) {
		const cancelled: TerminalExecResult = {
			output: "Terminal command cancelled before it started.",
			isError: true,
			cwd,
			durationMs: Math.max(0, now() - startedAt),
			truncated: false,
		};
		deps.onEvent?.({
			phase: "complete",
			command: logCommand,
			cwd,
			timestamp: now(),
			durationMs: cancelled.durationMs,
			isError: true,
			truncated: false,
		});
		return cancelled;
	}
	const controller = new AbortController();
	const linkAbort = () => {
		try {
			controller.abort();
		} catch {
			// Ignore abort errors from completed controllers.
		}
	};
	deps.signal?.addEventListener("abort", linkAbort, { once: true });
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const runPromise = deps.run(command, {
			cwd,
			signal: controller.signal,
		});
		const outcome = await new Promise<
			| { kind: "ran"; value: TerminalExecRunResult }
			| { kind: "timeout" }
			| { kind: "cancelled" }
		>((resolve) => {
			runPromise.then(
				(value) => resolve({ kind: "ran", value }),
				(error) =>
					resolve({
						kind: "ran",
						value: {
							output: `Terminal command failed: ${error instanceof Error ? error.message : String(error)}`,
							isError: true,
						},
					}),
			);
			timer = setTimeout(() => {
				linkAbort();
				resolve({ kind: "timeout" });
			}, timeout);
			deps.signal?.addEventListener(
				"abort",
				() => resolve({ kind: "cancelled" }),
				{ once: true },
			);
		});
		void runPromise.catch(() => undefined);
		const durationMs = Math.max(0, now() - startedAt);
		let result: TerminalExecResult;
		if (outcome.kind === "timeout") {
			result = {
				output: `Terminal command timed out after ${timeout}ms and was cancelled.`,
				isError: true,
				cwd,
				durationMs,
				truncated: false,
			};
		} else if (outcome.kind === "cancelled") {
			result = {
				output: "Terminal command cancelled.",
				isError: true,
				cwd,
				durationMs,
				truncated: false,
			};
		} else {
			const cleaned = truncateUtf8TerminalText(
				maskSensitiveTerminalText(sanitizeTerminalOutputText(outcome.value.output ?? "")),
			);
			result = {
				output: cleaned.text,
				isError: outcome.value.isError ?? false,
				cwd: outcome.value.cwd ?? cwd,
				durationMs,
				truncated: cleaned.truncated,
			};
		}
		deps.onEvent?.({
			phase: "complete",
			command: logCommand,
			cwd: result.cwd,
			timestamp: now(),
			durationMs: result.durationMs,
			isError: result.isError,
			truncated: result.truncated,
		});
		return result;
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		deps.signal?.removeEventListener("abort", linkAbort);
	}
}

const SHELL_TOKEN_SPLIT_RE = /[|&;><`]/;
const STANDALONE_SHELL_TOKEN_RE = /^(?:\||\|\||&&|;|>|>>|<|&)$/;
const COMMAND_SUBST_RE = /\$\(/;

function assertNoShellSyntax(tokens: string[], program: string): void {
	for (const token of tokens) {
		if (
			STANDALONE_SHELL_TOKEN_RE.test(token) ||
			COMMAND_SUBST_RE.test(token) ||
			token.includes("`") ||
			(SHELL_TOKEN_SPLIT_RE.test(token) &&
				!/^[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+$/.test(token))
		) {
			throw new Error(
				`${INVALID_REQUEST}:${program} does not run shell syntax; quote the URL or use 'help'.`,
			);
		}
		if (token.includes(";")) {
			throw new Error(
				`${INVALID_REQUEST}:${program} does not run shell syntax; quote the URL or use 'help'.`,
			);
		}
	}
}

export function tokenizeTerminalArgs(input: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let quote: '"' | "'" | null = null;
	let escaped = false;
	for (const char of input) {
		if (escaped) {
			current += char;
			escaped = false;
			continue;
		}
		if (quote === "'") {
			if (char === "'") quote = null;
			else current += char;
			continue;
		}
		if (quote === '"') {
			if (char === "\\") {
				escaped = true;
				continue;
			}
			if (char === '"') quote = null;
			else current += char;
			continue;
		}
		if (char === "\\") {
			escaped = true;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			continue;
		}
		if (char === " " || char === "\t" || char === "\n") {
			if (current) {
				tokens.push(current);
				current = "";
			}
			continue;
		}
		current += char;
	}
	if (escaped) current += "\\";
	if (quote !== null) {
		throw new Error(`${INVALID_REQUEST}:unterminated quote; use 'help'.`);
	}
	if (current) tokens.push(current);
	return tokens;
}

export interface BuiltinDownloadRequest {
	program: "curl" | "wget";
	url: string;
	outputPath?: string;
}

function parseHttpUrl(raw: string, program: string): string {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error(`${INVALID_REQUEST}:${program} needs a URL.`);
	let protocol = "";
	try {
		protocol = new URL(trimmed).protocol.toLowerCase();
	} catch {
		throw new Error(`${INVALID_REQUEST}:${program} needs a valid URL.`);
	}
	if (protocol !== "http:" && protocol !== "https:") {
		throw new Error(`${INVALID_REQUEST}:${program} URL must use http or https.`);
	}
	return trimmed;
}

export function parseBuiltinDownload(
	program: "curl" | "wget",
	argv: string[],
): BuiltinDownloadRequest {
	assertNoShellSyntax(argv, program);
	if (program === "curl") {
		const rest = [...argv];
		while (rest[0] === "-L") rest.shift();
		for (const token of rest) {
			if (token.startsWith("-")) {
				throw new Error(
					`${INVALID_REQUEST}:curl supports only -L; got '${token}'.`,
				);
			}
		}
		if (rest.length !== 1) {
			throw new Error(`${INVALID_REQUEST}:Usage: curl [-L] <url>.`);
		}
		return { program, url: parseHttpUrl(rest[0], program) };
	}
	let outputPath: string | undefined;
	const urls: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const token = argv[i];
		if (token === "-O" || token === "--output-document") {
			const next = argv[i + 1];
			if (!next || next.startsWith("-")) {
				throw new Error(`${INVALID_REQUEST}:wget -O needs a file path.`);
			}
			if (outputPath !== undefined) {
				throw new Error(`${INVALID_REQUEST}:wget accepts only one -O path.`);
			}
			outputPath = next;
			i += 1;
			continue;
		}
		if (token.startsWith("-")) {
			throw new Error(
				`${INVALID_REQUEST}:wget supports only -O <path>; got '${token}'.`,
			);
		}
		urls.push(token);
	}
	if (urls.length !== 1) {
		throw new Error(`${INVALID_REQUEST}:Usage: wget <url> [-O <path>].`);
	}
	return { program, url: parseHttpUrl(urls[0], program), outputPath };
}

export function formatWebFetchTerminalOutput(
	result: WebFetchResult,
	fallbackUrl: string,
): string {
	if (!result.ok) {
		const hint = WEB_FETCH_ERROR_HINTS[result.error ?? ""] ?? "";
		return [`web_fetch failed (${result.error ?? "fetch_failed"})${hint ? `: ${hint}` : ""}`, `url: ${fallbackUrl}`].join("\n");
	}
	return [
		`status: ${result.status ?? "?"}`,
		`final-url: ${result.finalUrl ?? fallbackUrl}`,
		`content-type: ${result.contentType ?? "?"}`,
		"",
		result.text ?? "",
	].join("\n");
}

export async function runBuiltinDownloadCommand(deps: {
	program: "curl" | "wget";
	args: string;
	webFetch: (
		url: string,
		maxChars?: number,
		signal?: AbortSignal,
	) => Promise<WebFetchResult>;
	fs?: WebFs;
	cwd?: string;
	authorizeWrite?: TerminalWriteApproval;
	signal?: AbortSignal;
}): Promise<{ output: string; isError?: boolean }> {
	if (deps.signal?.aborted) {
		return { output: "Command cancelled.", isError: true };
	}
	const cwd = deps.cwd ?? "/workspace";
	let request: BuiltinDownloadRequest;
	try {
		request = parseBuiltinDownload(deps.program, tokenizeTerminalArgs(deps.args));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const usage =
			deps.program === "curl"
				? "Usage: curl [-L] <url>."
				: "Usage: wget <url> [-O <path>].";
		return {
			output: `${message.replace(`${INVALID_REQUEST}:`, "").trim()} ${usage}`,
			isError: true,
		};
	}
	let result: WebFetchResult;
	try {
		result = await deps.webFetch(request.url, undefined, deps.signal);
	} catch (error) {
		if (deps.signal?.aborted) {
			return { output: "Command cancelled.", isError: true };
		}
		return {
			output: `web_fetch failed (fetch_failed): ${error instanceof Error ? error.message : String(error)}`,
			isError: true,
		};
	}
	if (!result.ok) {
		return { output: formatWebFetchTerminalOutput(result, request.url), isError: true };
	}
	const text = result.text ?? "";
	if (!request.outputPath) {
		return { output: formatWebFetchTerminalOutput(result, request.url) };
	}
	const guestPath = resolveTerminalGuestPath(request.outputPath, cwd);
	const normalized = normalizeTerminalWorkspacePath(guestPath, cwd);
	if (!normalized.ok) {
		return { output: `wget: ${normalized.error}`, isError: true };
	}
	const fs = deps.fs;
	if (!fs) {
		return { output: "wget: workspace storage is unavailable.", isError: true };
	}
	try {
		if (deps.authorizeWrite) {
			const approval = await deps.authorizeWrite(
				{ scope: "terminal", path: normalized.path },
				{ content: text },
			);
			if (approval !== true) {
				if (typeof approval !== "boolean" && approval.aborted) {
					return { output: "Command cancelled.", isError: true };
				}
				return {
					output: `wget: write to ${normalized.path} was not approved.`,
					isError: true,
				};
			}
		}
		await createVivariMountHost({ fs }).write(normalized.path, text);
	} catch (error) {
		return {
			output: `wget: ${error instanceof Error ? error.message : String(error)}`,
			isError: true,
		};
	}
	const bytes = new TextEncoder().encode(text).byteLength;
	return {
		output: [
			`Saved ${bytes} bytes to ${normalized.path}`,
			formatWebFetchTerminalOutput(result, request.url),
		].join("\n"),
	};
}

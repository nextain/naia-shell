import {
	type LocalBridgeApprovalHandler,
	fetchWithLocalBridgeApproval,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	loadLocalBridgeConfig,
	resolveBridgeFetch,
} from "./local-bridge-client";

export interface LocalBridgeCapabilityClientOptions {
	baseUrl?: string;
	token?: string | null;
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
	approvalToken?: string;
	onApprovalRequired?: LocalBridgeApprovalHandler;
}

export interface LocalBridgeExecStatus {
	enabled: boolean;
	workspaceRoot: string | null;
	defaultTimeoutMs: number;
	maxTimeoutMs: number;
	recentCount: number;
}

export interface LocalBridgeExecRequest {
	command: string;
	args?: string[];
	cwd?: string;
	timeoutMs?: number;
}

export interface LocalBridgeExecResult {
	ok: boolean;
	exitCode: number | null;
	signal: string | null;
	timedOut: boolean;
	stdout: string;
	stderr: string;
	truncated: boolean;
	durationMs: number;
	cwd: string;
	error?: string;
}

export interface LocalBridgeLlmProvider {
	id: string;
	name: string;
	endpoint: string;
	reachable: boolean;
	models: string[];
	latencyMs?: number;
}

export interface LocalBridgeLlmProvidersResponse {
	providers: LocalBridgeLlmProvider[];
}

export interface LocalBridgeLlmChatMessage {
	role: "system" | "user" | "assistant" | "tool";
	content: string | null;
	name?: string;
	tool_call_id?: string;
	tool_calls?: unknown[];
}

export interface LocalBridgeLlmChatRequest {
	endpoint?: string;
	provider?: string;
	model: string;
	messages: LocalBridgeLlmChatMessage[];
	tools?: unknown[];
	tool_choice?: unknown;
	temperature?: number;
	max_tokens?: number;
	stream?: boolean;
	gpuIndex?: number;
}

export interface LocalBridgeBrowserStatus {
	enabled: boolean;
	cdpUrl: string;
	reachable: boolean;
	browser?: string;
	protocolVersion?: string;
	error?: string;
}

export interface LocalBridgeBrowserTarget {
	id: string;
	type: string;
	title: string;
	url: string;
	webSocketDebuggerUrl?: string;
}

export interface LocalBridgeBrowserSnapshot {
	title: string;
	url: string;
	text: string;
	links?: Array<{ text: string; href: string }>;
}

export interface LocalBridgeBrowserScreenshot {
	mimeType: string;
	dataBase64: string;
}

export interface LocalBridgeCapabilitiesSnapshot {
	exec: LocalBridgeExecStatus | null;
	llmProviders: LocalBridgeLlmProvider[];
	browser: LocalBridgeBrowserStatus | null;
}

function normalizeRoot(baseUrl?: string): string {
	const raw = (baseUrl ?? loadLocalBridgeConfig().baseUrl).trim();
	return raw.replace(/\/+$/, "");
}

function resolveTargetToken(
	opts?: LocalBridgeCapabilityClientOptions,
): string | null {
	if (opts?.token !== undefined) return opts.token;
	const cfg = loadLocalBridgeConfig();
	const effectiveCfg = opts?.baseUrl ? { ...cfg, baseUrl: opts.baseUrl } : cfg;
	return getLocalBridgeToken(getLocalBridgeTargetKey(effectiveCfg));
}

function resolveAuth(opts?: LocalBridgeCapabilityClientOptions): {
	root: string;
	token: string;
	fetchFn: typeof fetch;
} {
	const token = resolveTargetToken(opts);
	if (!token) {
		throw new Error("local_bridge_unpaired");
	}
	return {
		root: normalizeRoot(opts?.baseUrl),
		token,
		fetchFn: resolveBridgeFetch(opts?.fetchImpl ?? fetch, { token }),
	};
}

export async function fetchLocalBridgeExecStatus(
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<LocalBridgeExecStatus | null> {
	const token = resolveTargetToken(opts);
	if (!token) return null;
	const root = normalizeRoot(opts?.baseUrl);
	try {
		const fetchFn = resolveBridgeFetch(opts?.fetchImpl ?? fetch, { token });
		const res = await fetchFn(`${root}/v1/exec/status`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/json",
			},
			signal: opts?.signal,
		});
		if (!res.ok) return null;
		const data = (await res.json()) as Partial<LocalBridgeExecStatus>;
		return {
			enabled: Boolean(data.enabled),
			workspaceRoot:
				typeof data.workspaceRoot === "string" ? data.workspaceRoot : null,
			defaultTimeoutMs:
				typeof data.defaultTimeoutMs === "number"
					? data.defaultTimeoutMs
					: 60_000,
			maxTimeoutMs:
				typeof data.maxTimeoutMs === "number" ? data.maxTimeoutMs : 600_000,
			recentCount: typeof data.recentCount === "number" ? data.recentCount : 0,
		};
	} catch {
		return null;
	}
}

export async function runLocalBridgeExec(
	req: LocalBridgeExecRequest,
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<LocalBridgeExecResult> {
	const { root, token, fetchFn } = resolveAuth(opts);
	const res = await fetchWithLocalBridgeApproval(
		`${root}/v1/exec`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify(req),
			signal: opts?.signal,
		},
		{
			fetchImpl: fetchFn,
			approvalToken: opts?.approvalToken,
			onApprovalRequired: opts?.onApprovalRequired,
		},
	);
	const data = (await res.json().catch(() => ({}))) as Partial<
		LocalBridgeExecResult & { message?: string }
	>;
	if (!res.ok) {
		throw new Error(
			data.error ?? data.message ?? `local_bridge_exec_http_${res.status}`,
		);
	}
	return {
		ok: Boolean(data.ok),
		exitCode: typeof data.exitCode === "number" ? data.exitCode : null,
		signal: typeof data.signal === "string" ? data.signal : null,
		timedOut: Boolean(data.timedOut),
		stdout: typeof data.stdout === "string" ? data.stdout : "",
		stderr: typeof data.stderr === "string" ? data.stderr : "",
		truncated: Boolean(data.truncated),
		durationMs: typeof data.durationMs === "number" ? data.durationMs : 0,
		cwd: typeof data.cwd === "string" ? data.cwd : "",
	};
}

export async function fetchLocalBridgeLlmProviders(
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<LocalBridgeLlmProvider[]> {
	const token = resolveTargetToken(opts);
	if (!token) return [];
	const root = normalizeRoot(opts?.baseUrl);
	try {
		const fetchFn = resolveBridgeFetch(opts?.fetchImpl ?? fetch, { token });
		const res = await fetchFn(`${root}/v1/llm/providers`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/json",
			},
			signal: opts?.signal,
		});
		if (!res.ok) return [];
		const data = (await res.json()) as {
			providers?: Array<
				Partial<LocalBridgeLlmProvider> & { available?: boolean }
			>;
		};
		return Array.isArray(data.providers)
			? data.providers.map((p) => ({
					id: typeof p.id === "string" ? p.id : "",
					name: typeof p.name === "string" ? p.name : String(p.id ?? ""),
					endpoint: typeof p.endpoint === "string" ? p.endpoint : "",
					reachable: Boolean(p.available ?? p.reachable),
					models: Array.isArray(p.models) ? p.models : [],
					latencyMs:
						typeof p.latencyMs === "number" ? p.latencyMs : undefined,
				}))
			: [];
	} catch {
		return [];
	}
}

export async function chatLocalBridgeLlm(
	req: LocalBridgeLlmChatRequest,
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<Record<string, unknown>> {
	if (req.stream) {
		throw new Error(
			"chatLocalBridgeLlm does not support stream: true; use an SSE reader or set stream: false",
		);
	}
	const { root, token, fetchFn } = resolveAuth(opts);
	const payload: Record<string, unknown> = { ...req, stream: false };
	if (typeof req.gpuIndex === "number") {
		payload.gpuIndex = req.gpuIndex;
	} else {
		delete payload.gpuIndex;
	}
	const res = await fetchFn(`${root}/v1/llm/chat/completions`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
			Accept: "application/json",
		},
		body: JSON.stringify(payload),
		signal: opts?.signal,
	});
	if (!res.ok) {
		const errBody = (await res.json().catch(() => ({}))) as {
			error?: string;
			message?: string;
		};
		throw new Error(
			errBody.error ??
				errBody.message ??
				`local_bridge_llm_http_${res.status}`,
		);
	}
	return (await res.json()) as Record<string, unknown>;
}

export async function fetchLocalBridgeBrowserStatus(
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<LocalBridgeBrowserStatus | null> {
	const token = resolveTargetToken(opts);
	if (!token) return null;
	const root = normalizeRoot(opts?.baseUrl);
	try {
		const fetchFn = resolveBridgeFetch(opts?.fetchImpl ?? fetch, { token });
		const res = await fetchFn(`${root}/v1/browser/status`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/json",
			},
			signal: opts?.signal,
		});
		if (!res.ok) return null;
		const data = (await res.json()) as Partial<LocalBridgeBrowserStatus> & {
			connected?: boolean;
		};
		return {
			enabled: Boolean(data.enabled),
			cdpUrl: typeof data.cdpUrl === "string" ? data.cdpUrl : "",
			reachable: Boolean(data.connected ?? data.reachable),
			browser: typeof data.browser === "string" ? data.browser : undefined,
			protocolVersion:
				typeof data.protocolVersion === "string"
					? data.protocolVersion
					: undefined,
			error: typeof data.error === "string" ? data.error : undefined,
		};
	} catch {
		return null;
	}
}

export async function fetchLocalBridgeBrowserTargets(
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<LocalBridgeBrowserTarget[]> {
	const { root, token, fetchFn } = resolveAuth(opts);
	const res = await fetchFn(`${root}/v1/browser/targets`, {
		method: "GET",
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "application/json",
		},
		signal: opts?.signal,
	});
	if (!res.ok) {
		throw new Error(`local_bridge_browser_targets_http_${res.status}`);
	}
	const data = (await res.json()) as { targets?: LocalBridgeBrowserTarget[] };
	return Array.isArray(data.targets) ? data.targets : [];
}

export async function navigateLocalBridgeBrowser(
	req: { url: string; targetId?: string },
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<{ ok: boolean; url?: string; targetId?: string }> {
	const { root, token, fetchFn } = resolveAuth(opts);
	const res = await fetchWithLocalBridgeApproval(
		`${root}/v1/browser/navigate`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify(req),
			signal: opts?.signal,
		},
		{
			fetchImpl: fetchFn,
			approvalToken: opts?.approvalToken,
			onApprovalRequired: opts?.onApprovalRequired,
		},
	);
	const data = (await res.json().catch(() => ({}))) as {
		ok?: boolean;
		url?: string;
		targetId?: string;
		error?: string;
	};
	if (!res.ok) {
		throw new Error(
			data.error ?? `local_bridge_browser_navigate_http_${res.status}`,
		);
	}
	return { ok: Boolean(data.ok ?? true), url: data.url, targetId: data.targetId };
}

export async function clickLocalBridgeBrowser(
	req: { selector: string; targetId?: string },
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<{ ok: boolean }> {
	const { root, token, fetchFn } = resolveAuth(opts);
	const res = await fetchWithLocalBridgeApproval(
		`${root}/v1/browser/click`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify(req),
			signal: opts?.signal,
		},
		{
			fetchImpl: fetchFn,
			approvalToken: opts?.approvalToken,
			onApprovalRequired: opts?.onApprovalRequired,
		},
	);
	const data = (await res.json().catch(() => ({}))) as {
		ok?: boolean;
		error?: string;
	};
	if (!res.ok) {
		throw new Error(
			data.error ?? `local_bridge_browser_click_http_${res.status}`,
		);
	}
	return { ok: Boolean(data.ok ?? true) };
}

export async function typeLocalBridgeBrowser(
	req: { selector: string; text: string; targetId?: string },
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<{ ok: boolean }> {
	const { root, token, fetchFn } = resolveAuth(opts);
	const res = await fetchWithLocalBridgeApproval(
		`${root}/v1/browser/type`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify(req),
			signal: opts?.signal,
		},
		{
			fetchImpl: fetchFn,
			approvalToken: opts?.approvalToken,
			onApprovalRequired: opts?.onApprovalRequired,
		},
	);
	const data = (await res.json().catch(() => ({}))) as {
		ok?: boolean;
		error?: string;
	};
	if (!res.ok) {
		throw new Error(
			data.error ?? `local_bridge_browser_type_http_${res.status}`,
		);
	}
	return { ok: Boolean(data.ok ?? true) };
}

export async function readLocalBridgeBrowser(
	req?: { selector?: string; targetId?: string; maxChars?: number },
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<LocalBridgeBrowserSnapshot> {
	const { root, token, fetchFn } = resolveAuth(opts);
	const res = await fetchFn(`${root}/v1/browser/read`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
			Accept: "application/json",
		},
		body: JSON.stringify(req ?? {}),
		signal: opts?.signal,
	});
	const data = (await res.json().catch(() => ({}))) as Partial<
		LocalBridgeBrowserSnapshot & { error?: string }
	>;
	if (!res.ok) {
		throw new Error(
			data.error ?? `local_bridge_browser_read_http_${res.status}`,
		);
	}
	return {
		title: typeof data.title === "string" ? data.title : "",
		url: typeof data.url === "string" ? data.url : "",
		text: typeof data.text === "string" ? data.text : "",
		links: Array.isArray(data.links) ? data.links : undefined,
	};
}

export async function snapshotLocalBridgeBrowser(
	req?: { targetId?: string; maxChars?: number },
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<LocalBridgeBrowserSnapshot> {
	const { root, token, fetchFn } = resolveAuth(opts);
	const res = await fetchFn(`${root}/v1/browser/snapshot`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
			Accept: "application/json",
		},
		body: JSON.stringify(req ?? {}),
		signal: opts?.signal,
	});
	const data = (await res.json().catch(() => ({}))) as Partial<
		LocalBridgeBrowserSnapshot & { error?: string }
	>;
	if (!res.ok) {
		throw new Error(
			data.error ?? `local_bridge_browser_snapshot_http_${res.status}`,
		);
	}
	return {
		title: typeof data.title === "string" ? data.title : "",
		url: typeof data.url === "string" ? data.url : "",
		text: typeof data.text === "string" ? data.text : "",
		links: Array.isArray(data.links) ? data.links : undefined,
	};
}

export async function screenshotLocalBridgeBrowser(
	req?: { targetId?: string; format?: "png" | "jpeg" },
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<LocalBridgeBrowserScreenshot> {
	const { root, token, fetchFn } = resolveAuth(opts);
	const res = await fetchFn(`${root}/v1/browser/screenshot`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
			Accept: "application/json",
		},
		body: JSON.stringify(req ?? {}),
		signal: opts?.signal,
	});
	const data = (await res.json().catch(() => ({}))) as Partial<
		LocalBridgeBrowserScreenshot & { error?: string }
	>;
	if (!res.ok) {
		throw new Error(
			data.error ?? `local_bridge_browser_screenshot_http_${res.status}`,
		);
	}
	return {
		mimeType: typeof data.mimeType === "string" ? data.mimeType : "image/png",
		dataBase64: typeof data.dataBase64 === "string" ? data.dataBase64 : "",
	};
}

export async function probeLocalBridgeCapabilities(
	opts?: LocalBridgeCapabilityClientOptions,
): Promise<LocalBridgeCapabilitiesSnapshot> {
	const [exec, llmProviders, browser] = await Promise.all([
		fetchLocalBridgeExecStatus(opts),
		fetchLocalBridgeLlmProviders(opts),
		fetchLocalBridgeBrowserStatus(opts),
	]);
	return { exec, llmProviders, browser };
}

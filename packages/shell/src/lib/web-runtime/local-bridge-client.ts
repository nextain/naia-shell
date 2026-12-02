import type { AgentBridge } from "./agent-bridge";

export type LocalBridgeAdapter =
	| "agy"
	| "claude"
	| "codex"
	| "local-openai"
	| "ssh";

export interface LocalBridgeConfig {
	baseUrl: string;
	adapter: LocalBridgeAdapter;
	model?: string;
	target?: string;
	endpoint?: string;
	persistToken: boolean;
}

export interface LocalBridgeHealth {
	ok: boolean;
	version?: string;
	adapters?: Array<{ id: string; available: boolean }>;
	pairedCount?: number;
	requiresPairing?: boolean;
	error?: string;
}

export interface PairResult {
	ok: boolean;
	tokenId?: string;
	expiresAt?: number;
	error?: string;
}

export const LOCAL_BRIDGE_CONFIG_KEY = "naia-local-bridge-config";
export const LOCAL_BRIDGE_TOKEN_KEY = "naia-local-bridge-token";

const VALID_ADAPTERS = new Set<LocalBridgeAdapter>([
	"agy",
	"claude",
	"codex",
	"local-openai",
	"ssh",
]);

const DEFAULT_CONFIG: LocalBridgeConfig = {
	baseUrl: "http://127.0.0.1:3940",
	adapter: "agy",
	persistToken: false,
};

function normalizeBaseUrl(raw: string): string {
	return raw.trim().replace(/\/+$/, "") || DEFAULT_CONFIG.baseUrl;
}

/**
 * [L10] Safe JSON parsing + schema validation with default recovery.
 */
export function loadLocalBridgeConfig(): LocalBridgeConfig {
	try {
		if (typeof localStorage === "undefined") {
			return { ...DEFAULT_CONFIG };
		}
		const raw = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
		if (!raw) return { ...DEFAULT_CONFIG };
		const parsed = JSON.parse(raw) as Partial<LocalBridgeConfig> | null;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return { ...DEFAULT_CONFIG };
		}
		const baseUrl =
			typeof parsed.baseUrl === "string" && parsed.baseUrl.trim().length > 0
				? normalizeBaseUrl(parsed.baseUrl)
				: DEFAULT_CONFIG.baseUrl;
		const adapter: LocalBridgeAdapter =
			typeof parsed.adapter === "string" &&
			VALID_ADAPTERS.has(parsed.adapter as LocalBridgeAdapter)
				? (parsed.adapter as LocalBridgeAdapter)
				: DEFAULT_CONFIG.adapter;
		const persistToken = parsed.persistToken === true;
		return {
			baseUrl,
			adapter,
			model: typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : undefined,
			target: typeof parsed.target === "string" && parsed.target.trim() ? parsed.target.trim() : undefined,
			endpoint:
				typeof parsed.endpoint === "string" && parsed.endpoint.trim()
					? parsed.endpoint.trim()
					: undefined,
			persistToken,
		};
	} catch {
		return { ...DEFAULT_CONFIG };
	}
}

export function saveLocalBridgeConfig(config: LocalBridgeConfig): void {
	const sanitized: LocalBridgeConfig = {
		baseUrl: normalizeBaseUrl(config.baseUrl),
		adapter: VALID_ADAPTERS.has(config.adapter) ? config.adapter : DEFAULT_CONFIG.adapter,
		model: config.model?.trim() || undefined,
		target: config.target?.trim() || undefined,
		endpoint: config.endpoint?.trim() || undefined,
		persistToken: config.persistToken === true,
	};
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.setItem(LOCAL_BRIDGE_CONFIG_KEY, JSON.stringify(sanitized));
		}
	} catch {
		// ignore storage quota/privacy errors
	}
}

/**
 * [H3] Bearer token storage: sessionStorage by default, localStorage only on opt-in.
 */
export function getLocalBridgeToken(): string | null {
	try {
		if (typeof sessionStorage !== "undefined") {
			const sessionTok = sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY);
			if (sessionTok && sessionTok.trim().length > 0) return sessionTok.trim();
		}
	} catch {
		// ignore
	}
	try {
		if (typeof localStorage !== "undefined") {
			const persistedTok = localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY);
			if (persistedTok && persistedTok.trim().length > 0) return persistedTok.trim();
		}
	} catch {
		// ignore
	}
	return null;
}

export function setLocalBridgeToken(token: string, persistToken = false): void {
	clearLocalBridgeToken();
	try {
		if (persistToken) {
			if (typeof localStorage !== "undefined") {
				localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, token);
			}
		} else if (typeof sessionStorage !== "undefined") {
			sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, token);
		}
	} catch {
		// ignore storage errors
	}
}

export function clearLocalBridgeToken(): void {
	try {
		if (typeof sessionStorage !== "undefined") {
			sessionStorage.removeItem(LOCAL_BRIDGE_TOKEN_KEY);
		}
	} catch {
		// ignore
	}
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.removeItem(LOCAL_BRIDGE_TOKEN_KEY);
		}
	} catch {
		// ignore
	}
}

export async function probeLocalBridge(
	baseUrl: string,
	fetchImpl: typeof fetch = fetch,
): Promise<LocalBridgeHealth> {
	const root = normalizeBaseUrl(baseUrl);
	try {
		const res = await fetchImpl(`${root}/health`, { method: "GET" });
		if (!res.ok) {
			return { ok: false, error: `HTTP ${res.status}` };
		}
		const data = (await res.json()) as LocalBridgeHealth;
		return { ...data, ok: Boolean(data?.ok) };
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

export async function pairLocalBridge(
	baseUrl: string,
	code: string,
	options?: { persistToken?: boolean; fetchImpl?: typeof fetch },
): Promise<PairResult> {
	const root = normalizeBaseUrl(baseUrl);
	const fetchImpl = options?.fetchImpl ?? fetch;
	const persistToken = options?.persistToken ?? loadLocalBridgeConfig().persistToken;
	try {
		const res = await fetchImpl(`${root}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: code.trim() }),
		});
		const data = (await res.json().catch(() => ({}))) as {
			token?: string;
			tokenId?: string;
			expiresAt?: number;
			message?: string;
			error?: string;
		};
		if (!res.ok || typeof data.token !== "string" || !data.token) {
			return {
				ok: false,
				error: data.message ?? data.error ?? `HTTP ${res.status}`,
			};
		}
		setLocalBridgeToken(data.token, persistToken);
		return {
			ok: true,
			tokenId: data.tokenId,
			expiresAt: data.expiresAt,
		};
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

export async function revokeLocalBridge(
	baseUrl: string,
	token?: string,
	fetchImpl: typeof fetch = fetch,
): Promise<void> {
	const root = normalizeBaseUrl(baseUrl);
	const activeToken = token ?? getLocalBridgeToken();
	try {
		if (activeToken) {
			await fetchImpl(`${root}/v1/pair/revoke`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${activeToken}`,
				},
			});
		}
	} catch {
		// Always clear local token even if bridge is unreachable
	} finally {
		clearLocalBridgeToken();
	}
}

export interface CreateLocalBridgeAgentDeps {
	emit: (event: string, payload: string) => void;
	getConfig?: () => LocalBridgeConfig;
	getToken?: () => string | null;
	fetchImpl?: typeof fetch;
}

/**
 * [H2] AgentBridge implementation using fetch() + Authorization: Bearer SSE streaming
 * (never EventSource ?token=).
 */
export function createLocalBridgeAgent(
	deps: CreateLocalBridgeAgentDeps,
): AgentBridge {
	const getConfig = deps.getConfig ?? loadLocalBridgeConfig;
	const getToken = deps.getToken ?? getLocalBridgeToken;
	const fetchImpl = deps.fetchImpl ?? fetch;
	const activeControllers = new Map<string, AbortController>();

	const emitResponse = (payload: Record<string, unknown>) => {
		deps.emit("agent_response", JSON.stringify(payload));
	};

	async function runStream(
		requestId: string,
		parsed: Record<string, unknown>,
	): Promise<void> {
		const cfg = getConfig();
		const token = getToken();
		if (!token) {
			emitResponse({
				type: "error",
				requestId,
				code: "local_bridge_unpaired",
				message: "Local bridge is not paired; please enter a 6-digit pairing code",
			});
			return;
		}

		const controller = new AbortController();
		activeControllers.set(requestId, controller);

		const adapter =
			typeof parsed.adapter === "string" &&
			VALID_ADAPTERS.has(parsed.adapter as LocalBridgeAdapter)
				? (parsed.adapter as LocalBridgeAdapter)
				: cfg.adapter;
		const model =
			typeof parsed.model === "string" && parsed.model.trim()
				? parsed.model.trim()
				: cfg.model;
		const target =
			typeof parsed.target === "string" && parsed.target.trim()
				? parsed.target.trim()
				: cfg.target;
		const endpoint =
			typeof parsed.endpoint === "string" && parsed.endpoint.trim()
				? parsed.endpoint.trim()
				: cfg.endpoint;

		const prompt =
			typeof parsed.prompt === "string"
				? parsed.prompt
				: typeof parsed.message === "string"
					? parsed.message
					: undefined;
		const messages = Array.isArray(parsed.messages) ? parsed.messages : undefined;

		const root = normalizeBaseUrl(cfg.baseUrl);
		try {
			const res = await fetchImpl(`${root}/v1/chat/stream`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					requestId,
					adapter,
					model,
					target,
					endpoint,
					prompt,
					messages,
				}),
				signal: controller.signal,
			});

			if (!res.ok) {
				emitResponse({
					type: "error",
					requestId,
					code: res.status === 401 ? "local_bridge_unauthorized" : "local_bridge_http_error",
					message: `Local bridge returned HTTP ${res.status}`,
				});
				return;
			}

			if (!res.body) {
				emitResponse({ type: "finish", requestId });
				return;
			}

			const reader = res.body.getReader();
			const decoder = new TextDecoder();
			let buffer = "";
			let currentEvent = "message";
			let emittedTerminal = false;

			const handleEvent = (eventName: string, dataStr: string) => {
				let data: Record<string, unknown> = {};
				try {
					data = JSON.parse(dataStr) as Record<string, unknown>;
				} catch {
					data = { text: dataStr };
				}
				if (eventName === "delta") {
					const text = typeof data.text === "string" ? data.text : "";
					if (text.length > 0) {
						emitResponse({ type: "text", requestId, text });
					}
				} else if (eventName === "done") {
					emittedTerminal = true;
					emitResponse({ type: "finish", requestId });
				} else if (eventName === "error") {
					emittedTerminal = true;
					emitResponse({
						type: "error",
						requestId,
						code: typeof data.code === "string" ? data.code : "local_bridge_error",
						message:
							typeof data.message === "string" ? data.message : "Local bridge error",
					});
				}
			};

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split(/\r?\n/);
				buffer = lines.pop() ?? "";
				for (const line of lines) {
					if (line === "") {
						currentEvent = "message";
						continue;
					}
					if (line.startsWith("event:")) {
						currentEvent = line.slice(6).trim();
					} else if (line.startsWith("data:")) {
						handleEvent(currentEvent, line.slice(5).trim());
					}
				}
			}

			if (!emittedTerminal) {
				emitResponse({ type: "finish", requestId });
			}
		} catch (err) {
			if (controller.signal.aborted) return;
			emitResponse({
				type: "error",
				requestId,
				code: "local_bridge_network_error",
				message: err instanceof Error ? err.message : String(err),
			});
		} finally {
			activeControllers.delete(requestId);
		}
	}

	function cancelStream(requestId: string): void {
		const controller = activeControllers.get(requestId);
		if (controller) {
			controller.abort();
			activeControllers.delete(requestId);
		}
		const cfg = getConfig();
		const token = getToken();
		if (!token) return;
		const root = normalizeBaseUrl(cfg.baseUrl);
		void fetchImpl(`${root}/v1/chat/abort`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ requestId }),
		}).catch(() => {
			// best-effort server-side abort
		});
	}

	return {
		sendLine(line: string): void {
			let parsed: Record<string, unknown> | null = null;
			try {
				const raw: unknown = JSON.parse(line);
				if (raw && typeof raw === "object" && !Array.isArray(raw)) {
					parsed = raw as Record<string, unknown>;
				}
			} catch {
				return;
			}
			if (!parsed) return;

			const type = parsed.type;
			const requestId =
				typeof parsed.requestId === "string" && parsed.requestId.trim().length > 0
					? parsed.requestId.trim()
					: "";

			if (type === "chat_request" && requestId) {
				void runStream(requestId, parsed);
			} else if (type === "cancel_stream" && requestId) {
				cancelStream(requestId);
			}
		},
	};
}

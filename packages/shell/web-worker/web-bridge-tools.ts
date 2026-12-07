import type {
	ToolCall,
	ToolExecutionResult,
	ToolSpec,
} from "@naia-agent/domain/chat.js";
import type { ToolExecutorPort } from "@naia-agent/ports/uc1.js";
import { WssRelayTransport } from "../src/lib/wss-relay-transport";

export const WEB_BRIDGE_TOOL_NAMES = [
	"bridge_exec",
	"bridge_cli_run",
	"bridge_browser_tabs",
	"bridge_browser_navigate",
	"bridge_browser_click",
	"bridge_browser_type",
	"bridge_browser_read",
	"bridge_browser_screenshot",
] as const;

export type WebBridgeToolName = (typeof WEB_BRIDGE_TOOL_NAMES)[number];

export const WEB_BRIDGE_TOOL_NAME_SET: ReadonlySet<string> = new Set(
	WEB_BRIDGE_TOOL_NAMES,
);

const BRIDGE_CLI_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const WEB_BRIDGE_DEFAULT_TIMEOUT_MS = 60_000;
export const WEB_BRIDGE_CLI_TIMEOUT_MS = 120_000;
export const WEB_BRIDGE_BROWSER_TIMEOUT_MS = 30_000;

export const WEB_BRIDGE_TOOL_SPECS: readonly ToolSpec[] = [
	{
		name: "bridge_exec",
		description:
			"페어링된 로컬 naia-bridge를 통해 워크스페이스 내에서 로컬 명령(빌드, 테스트, git 등)을 실행합니다. (Execute a local command inside the paired naia-bridge workspace.)",
		parameters: {
			type: "object",
			properties: {
				command: {
					type: "string",
					description: "실행할 명령어 또는 바이너리 이름 (예: node, git, pnpm).",
				},
				args: {
					type: "array",
					items: { type: "string" },
					description: "명령에 전달할 인자 배열 (선택).",
				},
				cwd: {
					type: "string",
					description: "허용된 워크스페이스 내 작업 디렉터리 경로 (선택).",
				},
				timeoutMs: {
					type: "integer",
					minimum: 1,
					maximum: 600_000,
					description: "실행 타임아웃(ms, 선택).",
				},
			},
			required: ["command"],
		},
	},
	{
		name: "bridge_cli_run",
		description:
			"페어링된 로컬 naia-bridge를 통해 로컬에 설치된 외부 코딩 CLI(claude, codex, gemini, agy)에 작업을 위임 실행합니다.",
		parameters: {
			type: "object",
			properties: {
				cli: {
					type: "string",
					description:
						"실행할 로컬 CLI 어댑터 ID (naia-bridge /v1/adapters에 등록된 어댑터, 예: claude, codex, gemini, agy, 커스텀 어댑터).",
				},
				prompt: {
					type: "string",
					description: "로컬 CLI에 전달할 프롬프트.",
				},
				cwd: {
					type: "string",
					description: "허용된 워크스페이스 내 작업 디렉터리 경로 (선택).",
				},
				sessionId: {
					type: "string",
					description: "이전 CLI 세션을 이어가기 위한 세션 ID (선택).",
				},
			},
			required: ["cli", "prompt"],
		},
	},
	{
		name: "bridge_browser_tabs",
		description:
			"페어링된 로컬 naia-bridge에 연결된 브라우저의 열린 탭 목록을 조회합니다.",
		parameters: {
			type: "object",
			properties: {},
		},
	},
	{
		name: "bridge_browser_navigate",
		description:
			"페어링된 로컬 naia-bridge 브라우저 탭을 지정한 URL로 이동합니다.",
		parameters: {
			type: "object",
			properties: {
				url: {
					type: "string",
					description: "이동할 http:// 또는 https:// URL.",
				},
				tabId: {
					type: "string",
					description: "대상 탭 ID (선택, 미지정 시 활성 탭).",
				},
			},
			required: ["url"],
		},
	},
	{
		name: "bridge_browser_click",
		description:
			"페어링된 로컬 naia-bridge 브라우저 페이지에서 CSS 선택자에 해당하는 요소를 클릭합니다.",
		parameters: {
			type: "object",
			properties: {
				selector: {
					type: "string",
					description: "클릭할 요소의 CSS 선택자.",
				},
				tabId: {
					type: "string",
					description: "대상 탭 ID (선택).",
				},
			},
			required: ["selector"],
		},
	},
	{
		name: "bridge_browser_type",
		description:
			"페어링된 로컬 naia-bridge 브라우저 페이지의 입력 요소에 텍스트를 입력합니다.",
		parameters: {
			type: "object",
			properties: {
				selector: {
					type: "string",
					description: "텍스트를 입력할 요소의 CSS 선택자.",
				},
				text: {
					type: "string",
					description: "입력할 텍스트.",
				},
				tabId: {
					type: "string",
					description: "대상 탭 ID (선택).",
				},
			},
			required: ["selector", "text"],
		},
	},
	{
		name: "bridge_browser_read",
		description:
			"페어링된 로컬 naia-bridge 브라우저 페이지(또는 지정 CSS 선택자 영역)의 텍스트/DOM 내용을 읽습니다.",
		parameters: {
			type: "object",
			properties: {
				selector: {
					type: "string",
					description: "읽을 영역의 CSS 선택자 (선택, 미지정 시 전체 페이지).",
				},
				tabId: {
					type: "string",
					description: "대상 탭 ID (선택).",
				},
			},
		},
	},
	{
		name: "bridge_browser_screenshot",
		description:
			"페어링된 로컬 naia-bridge 브라우저 탭의 현재 화면을 캡처합니다.",
		parameters: {
			type: "object",
			properties: {
				tabId: {
					type: "string",
					description: "대상 탭 ID (선택).",
				},
			},
		},
	},
];

export interface WebBridgeConfig {
	baseUrl?: string | null;
	token?: string | null;
	transportMode?: "http" | "relay";
	relayUrl?: string | null;
	bridgeId?: string | null;
	availableAdapters?: string[];
}

export interface MakeWebBridgeExecutorDeps {
	getConfig: () => WebBridgeConfig | null | undefined;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
}

/**
 * Validate and normalize a naia-bridge HTTP(S) base URL (stripping trailing slashes).
 * Returns `null` for empty, malformed, control-character, or non-HTTP(S) inputs.
 */
export function resolveBridgeBaseUrl(
	baseUrl: string | null | undefined,
): string | null {
	if (typeof baseUrl !== "string") return null;
	const trimmed = baseUrl.trim();
	if (!trimmed) return null;
	// biome-ignore lint/suspicious/noControlCharactersInRegex: Reject control characters or whitespace in URL input.
	if (/[\x00-\x1f\x7f\s]/.test(trimmed)) return null;
	if (!/^https?:\/\//i.test(trimmed)) return null;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return null;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return null;
	}
	const pathname = parsed.pathname.replace(/\/+$/, "");
	return `${parsed.origin}${pathname}`;
}

function resolveActiveBridgeAuth(
	config: WebBridgeConfig | null | undefined,
): {
	baseUrl: string;
	token: string;
	transportMode: "http" | "relay";
	relayUrl?: string;
	bridgeId?: string;
} | null {
	const baseUrl = resolveBridgeBaseUrl(config?.baseUrl);
	const token = typeof config?.token === "string" ? config.token.trim() : "";
	if (!baseUrl || !token) return null;
	const transportMode = config?.transportMode === "relay" ? "relay" : "http";
	const relayUrl =
		typeof config?.relayUrl === "string" && config.relayUrl.trim()
			? config.relayUrl.trim()
			: undefined;
	const bridgeId =
		typeof config?.bridgeId === "string" && config.bridgeId.trim()
			? config.bridgeId.trim()
			: undefined;
	return { baseUrl, token, transportMode, relayUrl, bridgeId };
}

function redactToken(text: string, token: string): string {
	if (!token || !text.includes(token)) return text;
	return text.split(token).join("[REDACTED]");
}

function formatHttpError(
	toolName: string,
	status: number,
	errorCode: string,
	message: string,
	token: string,
): string {
	if (status === 403) {
		if (errorCode === "exec_disabled") {
			return "로컬 명령 실행이 비활성화되어 있습니다(exec_disabled). naia-bridge를 --allow-exec 또는 NAIA_BRIDGE_ALLOW_EXEC=1 옵션으로 실행한 뒤 다시 시도해 주세요.";
		}
		if (errorCode === "browser_disabled") {
			return "로컬 브라우저 제어가 비활성화되어 있습니다(browser_disabled). naia-bridge를 --allow-browser 또는 NAIA_BRIDGE_ALLOW_BROWSER=1 옵션으로 실행한 뒤 다시 시도해 주세요.";
		}
		if (errorCode === "cwd_outside_workspace") {
			return "요청한 작업 디렉터리(cwd)가 허용된 워크스페이스 범위를 벗어났습니다(cwd_outside_workspace). 허용된 워크스페이스 내부 경로를 지정해 주세요.";
		}
	}
	if (status === 401) {
		return "로컬 브릿지 인증에 실패했습니다(HTTP 401 unauthorized). 페어링 토큰이 만료되었거나 유효하지 않으므로 로컬 브릿지를 다시 페어링해 주세요.";
	}
	const safeCode = redactToken(errorCode, token);
	const safeMsg = redactToken(message, token);
	const detail = [safeCode, safeMsg].filter(Boolean).join(": ");
	return `${toolName} failed (HTTP ${status}${detail ? ` — ${detail}` : ""})`;
}

interface PreparedBridgeRequest {
	method: "GET" | "POST";
	path: string;
	body?: Record<string, unknown>;
	timeoutMs: number;
}

function prepareBridgeRequest(
	call: ToolCall,
	overrideTimeoutMs?: number,
): { ok: true; req: PreparedBridgeRequest } | { ok: false; error: string } {
	const args =
		call.args && typeof call.args === "object" && !Array.isArray(call.args)
			? (call.args as Record<string, unknown>)
			: {};

	switch (call.name) {
		case "bridge_exec": {
			const command =
				typeof args.command === "string" ? args.command.trim() : "";
			if (!command) {
				return { ok: false, error: "bridge_exec failed: command is required" };
			}
			const body: Record<string, unknown> = { command };
			if (args.args !== undefined) {
				if (
					!Array.isArray(args.args) ||
					!args.args.every((item) => typeof item === "string")
				) {
					return {
						ok: false,
						error: "bridge_exec failed: args must be an array of strings",
					};
				}
				body.args = args.args;
			}
			if (typeof args.cwd === "string" && args.cwd.trim()) {
				body.cwd = args.cwd.trim();
			}
			let timeoutMs = overrideTimeoutMs ?? WEB_BRIDGE_DEFAULT_TIMEOUT_MS;
			if (args.timeoutMs !== undefined) {
				if (
					typeof args.timeoutMs !== "number" ||
					!Number.isFinite(args.timeoutMs) ||
					args.timeoutMs <= 0
				) {
					return {
						ok: false,
						error: "bridge_exec failed: timeoutMs must be a positive number",
					};
				}
				body.timeoutMs = Math.round(args.timeoutMs);
				if (overrideTimeoutMs === undefined) {
					timeoutMs = Math.max(
						WEB_BRIDGE_DEFAULT_TIMEOUT_MS,
						Math.round(args.timeoutMs) + 5_000,
					);
				}
			}
			return {
				ok: true,
				req: { method: "POST", path: "/v1/exec", body, timeoutMs },
			};
		}

		case "bridge_cli_run": {
			const cli = typeof args.cli === "string" ? args.cli.trim() : "";
			if (!BRIDGE_CLI_ID_PATTERN.test(cli)) {
				return {
					ok: false,
					error:
						"bridge_cli_run failed: cli must be a valid adapter ID matching /^[a-z0-9][a-z0-9_-]{0,63}$/",
				};
			}
			const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
			if (!prompt) {
				return {
					ok: false,
					error: "bridge_cli_run failed: prompt is required",
				};
			}
			const body: Record<string, unknown> = { cli, prompt };
			if (typeof args.cwd === "string" && args.cwd.trim()) {
				body.cwd = args.cwd.trim();
			}
			if (typeof args.sessionId === "string" && args.sessionId.trim()) {
				body.sessionId = args.sessionId.trim();
			}
			return {
				ok: true,
				req: {
					method: "POST",
					path: "/v1/cli/run",
					body,
					timeoutMs: overrideTimeoutMs ?? WEB_BRIDGE_CLI_TIMEOUT_MS,
				},
			};
		}

		case "bridge_browser_tabs": {
			return {
				ok: true,
				req: {
					method: "GET",
					path: "/v1/browser/tabs",
					timeoutMs: overrideTimeoutMs ?? WEB_BRIDGE_BROWSER_TIMEOUT_MS,
				},
			};
		}

		case "bridge_browser_navigate": {
			const url = typeof args.url === "string" ? args.url.trim() : "";
			if (!url) {
				return {
					ok: false,
					error: "bridge_browser_navigate failed: url is required",
				};
			}
			const body: Record<string, unknown> = { url };
			if (typeof args.tabId === "string" && args.tabId.trim()) {
				body.tabId = args.tabId.trim();
			}
			return {
				ok: true,
				req: {
					method: "POST",
					path: "/v1/browser/navigate",
					body,
					timeoutMs: overrideTimeoutMs ?? WEB_BRIDGE_BROWSER_TIMEOUT_MS,
				},
			};
		}

		case "bridge_browser_click": {
			const selector =
				typeof args.selector === "string" ? args.selector.trim() : "";
			if (!selector) {
				return {
					ok: false,
					error: "bridge_browser_click failed: selector is required",
				};
			}
			const body: Record<string, unknown> = { selector };
			if (typeof args.tabId === "string" && args.tabId.trim()) {
				body.tabId = args.tabId.trim();
			}
			return {
				ok: true,
				req: {
					method: "POST",
					path: "/v1/browser/click",
					body,
					timeoutMs: overrideTimeoutMs ?? WEB_BRIDGE_BROWSER_TIMEOUT_MS,
				},
			};
		}

		case "bridge_browser_type": {
			const selector =
				typeof args.selector === "string" ? args.selector.trim() : "";
			if (!selector) {
				return {
					ok: false,
					error: "bridge_browser_type failed: selector is required",
				};
			}
			if (typeof args.text !== "string") {
				return {
					ok: false,
					error: "bridge_browser_type failed: text is required",
				};
			}
			const body: Record<string, unknown> = { selector, text: args.text };
			if (typeof args.tabId === "string" && args.tabId.trim()) {
				body.tabId = args.tabId.trim();
			}
			return {
				ok: true,
				req: {
					method: "POST",
					path: "/v1/browser/type",
					body,
					timeoutMs: overrideTimeoutMs ?? WEB_BRIDGE_BROWSER_TIMEOUT_MS,
				},
			};
		}

		case "bridge_browser_read": {
			const body: Record<string, unknown> = {};
			if (typeof args.selector === "string" && args.selector.trim()) {
				body.selector = args.selector.trim();
			}
			if (typeof args.tabId === "string" && args.tabId.trim()) {
				body.tabId = args.tabId.trim();
			}
			return {
				ok: true,
				req: {
					method: "POST",
					path: "/v1/browser/read",
					body,
					timeoutMs: overrideTimeoutMs ?? WEB_BRIDGE_BROWSER_TIMEOUT_MS,
				},
			};
		}

		case "bridge_browser_screenshot": {
			const body: Record<string, unknown> = {};
			if (typeof args.tabId === "string" && args.tabId.trim()) {
				body.tabId = args.tabId.trim();
			}
			return {
				ok: true,
				req: {
					method: "POST",
					path: "/v1/browser/screenshot",
					body,
					timeoutMs: overrideTimeoutMs ?? WEB_BRIDGE_BROWSER_TIMEOUT_MS,
				},
			};
		}

		default:
			return {
				ok: false,
				error: `Unsupported bridge tool: ${call.name}`,
			};
	}
}

export function makeWebBridgeExecutor(
	deps: MakeWebBridgeExecutorDeps,
): ToolExecutorPort {
	const overrideTimeoutMs =
		typeof deps.timeoutMs === "number" &&
		Number.isFinite(deps.timeoutMs) &&
		deps.timeoutMs > 0
			? deps.timeoutMs
			: undefined;

	return {
		specs: () => {
			const auth = resolveActiveBridgeAuth(deps.getConfig());
			return auth ? [...WEB_BRIDGE_TOOL_SPECS] : [];
		},

		execute: async (
			call: ToolCall,
			opts?: { signal?: AbortSignal; requestId?: string },
		): Promise<ToolExecutionResult> => {
			if (!WEB_BRIDGE_TOOL_NAME_SET.has(call.name)) {
				return {
					output: `Unsupported bridge tool: ${call.name}`,
					isError: true,
				};
			}

			// Fail-closed: never call the bridge without a valid baseUrl and Bearer token.
			const auth = resolveActiveBridgeAuth(deps.getConfig());
			if (!auth) {
				return {
					output:
						"로컬 브릿지(naia-bridge)가 페어링되어 있지 않습니다. 설정에서 로컬 브릿지를 연결하고 페어링 토큰을 발급한 뒤 다시 시도해 주세요. (local_bridge_unpaired)",
					isError: true,
				};
			}

			const prepared = prepareBridgeRequest(call, overrideTimeoutMs);
			if (!prepared.ok) {
				return { output: prepared.error, isError: true };
			}

			const fetcher = deps.fetchImpl ?? globalThis.fetch;
			if (typeof fetcher !== "function") {
				return {
					output: `${call.name} failed (fetch unavailable)`,
					isError: true,
				};
			}

			if (opts?.signal?.aborted) {
				return { output: `${call.name} failed (cancelled)`, isError: true };
			}

			const controller = new AbortController();
			let timedOut = false;
			const onOuterAbort = () => controller.abort();
			opts?.signal?.addEventListener("abort", onOuterAbort, { once: true });
			const timer = setTimeout(() => {
				timedOut = true;
				controller.abort();
			}, prepared.req.timeoutMs);

			try {
				const headers: Record<string, string> = {
					Authorization: `Bearer ${auth.token}`,
					Accept: "application/json",
				};
				if (prepared.req.method === "POST") {
					headers["Content-Type"] = "application/json";
				}

				let res: Response;
				if (
					!deps.fetchImpl &&
					auth.transportMode === "relay" &&
					auth.relayUrl &&
					auth.bridgeId
				) {
					const relay = new WssRelayTransport({
						relayUrl: auth.relayUrl,
						bridgeId: auth.bridgeId,
						bearerToken: auth.token,
					});
					try {
						const rpcRes = await relay.request(
							{
								method: prepared.req.method,
								path: prepared.req.path,
								headers,
								...(prepared.req.method === "POST"
									? { body: prepared.req.body ?? {} }
									: {}),
							},
							{ signal: controller.signal },
						);
						const bodyText =
							rpcRes.bodyJson !== undefined
								? JSON.stringify(rpcRes.bodyJson)
								: new TextDecoder().decode(rpcRes.bodyBytes);
						res = new Response(bodyText, {
							status: rpcRes.status,
							headers: {
								"Content-Type":
									rpcRes.bodyJson !== undefined
										? "application/json; charset=utf-8"
										: "text/plain; charset=utf-8",
								...(rpcRes.headers ?? {}),
							},
						});
					} finally {
						relay.close();
					}
				} else {
					res = await fetcher(`${auth.baseUrl}${prepared.req.path}`, {
						method: prepared.req.method,
						headers,
						...(prepared.req.method === "POST"
							? { body: JSON.stringify(prepared.req.body ?? {}) }
							: {}),
						signal: controller.signal,
					});
				}

				if (res.status === 202) {
					const rawApproval = (await res.json().catch(() => ({}))) as Record<
						string,
						unknown
					>;
					const approvalId =
						typeof rawApproval.approvalId === "string" &&
						rawApproval.approvalId.trim().length > 0
							? rawApproval.approvalId.trim()
							: typeof rawApproval.challengeId === "string"
								? rawApproval.challengeId.trim()
								: "";
					if (!approvalId) {
						return {
							output: JSON.stringify({
								error: "invalid_approval_response",
								status: 202,
								message: `${call.name} returned HTTP 202 without approvalId`,
							}),
							isError: true,
						};
					}
					const summary =
						typeof rawApproval.summary === "string" &&
						rawApproval.summary.trim().length > 0
							? rawApproval.summary.trim()
							: `${call.name} requires user approval`;
					const expiresAt =
						typeof rawApproval.expiresAt === "number"
							? rawApproval.expiresAt
							: 0;
					const approvalPayload: Record<string, unknown> = {
						ok: false,
						status: "approval_required",
						approvalRequired: true,
						approvalId,
						summary,
						expiresAt,
					};
					if (typeof rawApproval.approvalCode === "string") {
						approvalPayload.approvalCode = rawApproval.approvalCode;
					}
					if (typeof rawApproval.tool === "string") {
						approvalPayload.tool = rawApproval.tool;
					}
					if (
						rawApproval.riskTier === "standard" ||
						rawApproval.riskTier === "destructive"
					) {
						approvalPayload.riskTier = rawApproval.riskTier;
					}
					return {
						output: JSON.stringify(approvalPayload, null, 2),
						isError: false,
					};
				}

				if (!res.ok) {
					let errorCode = "";
					let message = "";
					try {
						const rawText = await res.text();
						try {
							const parsed = JSON.parse(rawText) as {
								error?: unknown;
								message?: unknown;
							};
							if (typeof parsed?.error === "string") errorCode = parsed.error;
							if (typeof parsed?.message === "string")
								message = parsed.message;
						} catch {
							message = rawText.replace(/\s+/g, " ").trim().slice(0, 200);
						}
					} catch {
						// ignore body read error
					}
					return {
						output: formatHttpError(
							call.name,
							res.status,
							errorCode,
							message,
							auth.token,
						),
						isError: true,
					};
				}

				const contentType = res.headers.get("content-type") ?? "";
				let output: string;
				if (contentType.includes("application/json")) {
					const parsed = await res.json();
					output = JSON.stringify(parsed, null, 2);
				} else {
					const text = await res.text();
					try {
						output = JSON.stringify(JSON.parse(text), null, 2);
					} catch {
						output = text;
					}
				}
				return {
					output: redactToken(output, auth.token),
					isError: false,
				};
			} catch (err: unknown) {
				if (timedOut) {
					return {
						output: `${call.name} failed (timeout after ${prepared.req.timeoutMs}ms)`,
						isError: true,
					};
				}
				if (opts?.signal?.aborted) {
					return { output: `${call.name} failed (cancelled)`, isError: true };
				}
				const rawMessage = err instanceof Error ? err.message : String(err);
				const safeMessage = redactToken(rawMessage, auth.token);
				return {
					output: `${call.name} failed (로컬 브릿지 네트워크 연결 오류: ${safeMessage || "network error"})`,
					isError: true,
				};
			} finally {
				clearTimeout(timer);
				opts?.signal?.removeEventListener("abort", onOuterAbort);
			}
		},
	};
}

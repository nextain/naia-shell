import type { AgentBridge } from "./agent-bridge";

export type WebChatEngine = "direct" | "vivari-codex";

export const WEB_CHAT_ENGINE_STORAGE_KEY = "naia-web-chat-engine";

export function getWebChatEngine(): WebChatEngine {
	try {
		const value = localStorage.getItem(WEB_CHAT_ENGINE_STORAGE_KEY);
		return value === "vivari-codex" ? "vivari-codex" : "direct";
	} catch {
		return "direct";
	}
}

export function setWebChatEngine(engine: WebChatEngine): void {
	localStorage.setItem(
		WEB_CHAT_ENGINE_STORAGE_KEY,
		engine === "vivari-codex" ? "vivari-codex" : "direct",
	);
}

let vivariBridge: AgentBridge | null = null;

export function setVivariCodexBridge(bridge: AgentBridge | null): void {
	vivariBridge = bridge;
}

export function getVivariCodexBridge(): AgentBridge | null {
	return vivariBridge;
}

export function createWebChatEngineRouter(deps: {
	direct: AgentBridge;
	getVivari: () => AgentBridge | null;
	getEngine: () => WebChatEngine;
	emit: (event: string, payload: string) => void;
}): AgentBridge {
	const owners = new Map<string, AgentBridge>();
	const rememberOwner = (requestId: string | null, owner: AgentBridge) => {
		if (!requestId) return;
		owners.set(requestId, owner);
		if (owners.size > 256) {
			const oldest = owners.keys().next().value;
			if (oldest !== undefined) owners.delete(oldest);
		}
	};
	return {
		sendLine(line: string): void {
			let parsed: { type?: unknown; requestId?: unknown } | null = null;
			try {
				parsed = JSON.parse(line) as { type?: unknown; requestId?: unknown };
			} catch {
				parsed = null;
			}
			const type = parsed?.type;
			const requestId =
				typeof parsed?.requestId === "string" ? parsed.requestId : null;
			if (type === "chat_request") {
				if (deps.getEngine() !== "vivari-codex") {
					rememberOwner(requestId, deps.direct);
					deps.direct.sendLine(line);
					return;
				}
				const vivari = deps.getVivari();
				if (!vivari) {
					deps.emit(
						"agent_response",
						JSON.stringify({
							type: "error",
							requestId: requestId ?? "",
							code: "vivari_codex_unavailable",
							message: "Vivari Codex engine is not available",
						}),
					);
					return;
				}
				rememberOwner(requestId, vivari);
				vivari.sendLine(line);
				return;
			}
			if (
				(type === "cancel_stream" || type === "approval_response") &&
				requestId
			) {
				const owner = owners.get(requestId) ?? deps.direct;
				if (type === "cancel_stream") owners.delete(requestId);
				owner.sendLine(line);
				return;
			}
			deps.direct.sendLine(line);
		},
	};
}

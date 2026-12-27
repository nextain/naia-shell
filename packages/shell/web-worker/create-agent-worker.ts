export interface AccountSessionReadyResponse {
	kind: "account-session-ready";
	action: "open" | "lock" | "wipe" | string;
	requestId?: string;
	ok: boolean;
	wiped?: boolean;
}

export interface LocalBridgeWorkerConfig {
	baseUrl: string;
	token: string;
	transportMode?: "http" | "relay";
	relayUrl?: string | null;
	bridgeId?: string | null;
}

export interface StagedTurnAttachmentItem {
	readonly localRef: string;
	readonly mimeType: "image/png" | "image/jpeg" | "image/webp";
	readonly dataBase64: string;
	readonly name?: string;
}

export type AgentWorkerHandle = Worker & {
	openAccountSession(
		accountId: string,
		secret: string,
	): Promise<AccountSessionReadyResponse>;
	lockAccountSession(accountId?: string): Promise<AccountSessionReadyResponse>;
	wipeAccountSession(accountId: string): Promise<AccountSessionReadyResponse>;
	setLocalBridgeConfig(config: LocalBridgeWorkerConfig | null): void;
	stageTurnAttachments(
		requestId: string,
		items: readonly StagedTurnAttachmentItem[],
	): void;
	clearTurnAttachments(requestId: string): void;
};

const ACCOUNT_SESSION_TIMEOUT_MS = 15_000;
let accountSessionRequestSeq = 0;

function sendAccountSessionCommand(
	worker: Worker,
	payload:
		| { action: "open"; accountId: string; secret: string }
		| { action: "lock"; accountId?: string }
		| { action: "wipe"; accountId: string },
): Promise<AccountSessionReadyResponse> {
	const requestId = `acct-session-${++accountSessionRequestSeq}-${Date.now()}`;
	return new Promise<AccountSessionReadyResponse>((resolve) => {
		let settled = false;
		const cleanup = () => {
			clearTimeout(timer);
			worker.removeEventListener("message", onMessage);
			worker.removeEventListener("error", onError);
		};
		const finish = (response: AccountSessionReadyResponse) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(response);
		};
		const onMessage = (event: Event) => {
			const data = (event as MessageEvent).data;
			if (
				!data ||
				typeof data !== "object" ||
				data.kind !== "account-session-ready" ||
				data.requestId !== requestId
			) {
				return;
			}
			finish({
				kind: "account-session-ready",
				action: typeof data.action === "string" ? data.action : payload.action,
				requestId,
				ok: data.ok === true,
				...(typeof data.wiped === "boolean" ? { wiped: data.wiped } : {}),
			});
		};
		const onError = () => {
			finish({
				kind: "account-session-ready",
				action: payload.action,
				requestId,
				ok: false,
				...(payload.action === "wipe" ? { wiped: false } : {}),
			});
		};
		const timer = setTimeout(() => {
			finish({
				kind: "account-session-ready",
				action: payload.action,
				requestId,
				ok: false,
				...(payload.action === "wipe" ? { wiped: false } : {}),
			});
		}, ACCOUNT_SESSION_TIMEOUT_MS);

		worker.addEventListener("message", onMessage);
		worker.addEventListener("error", onError);
		worker.postMessage({
			kind: "naia-agent-account-session",
			...payload,
			requestId,
		});
	});
}

export function attachAccountSessionControls(
	worker: Worker,
): AgentWorkerHandle {
	return Object.assign(worker, {
		openAccountSession(accountId: string, secret: string) {
			return sendAccountSessionCommand(worker, {
				action: "open",
				accountId,
				secret,
			});
		},
		lockAccountSession(accountId?: string) {
			return sendAccountSessionCommand(
				worker,
				accountId !== undefined
					? { action: "lock", accountId }
					: { action: "lock" },
			);
		},
		wipeAccountSession(accountId: string) {
			return sendAccountSessionCommand(worker, {
				action: "wipe",
				accountId,
			});
		},
		setLocalBridgeConfig(config: LocalBridgeWorkerConfig | null) {
			worker.postMessage({
				kind: "naia-agent-bridge-config",
				baseUrl: config?.baseUrl ?? null,
				token: config?.token ?? null,
				transportMode: config?.transportMode ?? "http",
				relayUrl: config?.relayUrl ?? null,
				bridgeId: config?.bridgeId ?? null,
			});
		},
		stageTurnAttachments(
			requestId: string,
			items: readonly StagedTurnAttachmentItem[],
		) {
			worker.postMessage({
				kind: "stage_turn_attachments",
				requestId,
				items,
			});
		},
		clearTurnAttachments(requestId: string) {
			worker.postMessage({
				kind: "clear_turn_attachments",
				requestId,
			});
		},
	});
}

export function createAgentWorker(): AgentWorkerHandle {
	const worker = new Worker(new URL("./agent-worker.ts", import.meta.url), {
		type: "module",
		name: "naia-agent",
	});
	return attachAccountSessionControls(worker);
}

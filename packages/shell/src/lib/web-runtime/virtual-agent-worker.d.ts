declare module "virtual:naia-agent-worker" {
	export interface AccountSessionReadyResponse {
		kind: "account-session-ready";
		action: "open" | "lock" | "wipe" | string;
		requestId?: string;
		ok: boolean;
		wiped?: boolean;
	}

	export type AgentWorkerHandle = Worker & {
		openAccountSession?: (
			accountId: string,
			secret: string,
		) => Promise<AccountSessionReadyResponse>;
		lockAccountSession?: (
			accountId?: string,
		) => Promise<AccountSessionReadyResponse>;
		wipeAccountSession?: (
			accountId: string,
		) => Promise<AccountSessionReadyResponse>;
	};

	export function createAgentWorker(): AgentWorkerHandle;
}

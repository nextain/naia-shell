import {
	LAB_GATEWAY_URL,
	loadConfig,
	resolveConfiguredGatewayUrl,
} from "../config";
import { getWebAuthKey } from "../web-runtime/web-auth";
import {
	type BugReportInput,
	type BugReportPayload,
	type CollectedBugReportDiagnostics,
	type SubmitBugReportResult,
	buildBugReportPayload,
	collectBugReportDiagnostics,
	submitBugReport,
} from "./bug-report";

export interface BugReportConsentRequest {
	id: string;
	payload: BugReportPayload;
	approve: (approvedPayload: BugReportPayload) => void;
	cancel: () => void;
}

export type BugReportConsentHandler = (req: BugReportConsentRequest) => void;

export interface RequestBugReportOptions {
	gatewayUrl?: string;
	authToken?: string;
	fetchImpl?: typeof fetch;
	collectDefaults?: boolean;
}

export type RequestBugReportResult =
	| SubmitBugReportResult
	| { ok: false; cancelled: true; error?: string };

const consentListeners = new Set<BugReportConsentHandler>();
let requestCounter = 0;

export function onBugReportConsentRequest(
	handler: BugReportConsentHandler,
): () => void {
	consentListeners.add(handler);
	return () => {
		consentListeners.delete(handler);
	};
}

export function hasBugReportConsentListener(): boolean {
	return consentListeners.size > 0;
}

function resolveBugReportGatewayUrl(override?: string): string {
	if (override?.trim()) return override.trim();
	try {
		const configured = resolveConfiguredGatewayUrl(loadConfig());
		if (configured?.trim()) return configured.trim();
	} catch {
		// fall back to LAB_GATEWAY_URL
	}
	return LAB_GATEWAY_URL;
}

function resolveBugReportAuthToken(override?: string): string | undefined {
	if (override?.trim()) return override.trim();
	try {
		const webKey = getWebAuthKey();
		if (webKey?.trim()) return webKey.trim();
	} catch {
		// ignore
	}
	try {
		const config = loadConfig();
		if (config?.apiKey?.trim()) return config.apiKey.trim();
	} catch {
		// ignore
	}
	return undefined;
}

/**
 * Agent tool entry point: collects/sanitizes diagnostics, opens the explicit
 * user consent modal via the consent bus, and submits to the gateway ONLY if
 * the user explicitly approves.
 */
export async function requestBugReportWithConsent(
	input: BugReportInput,
	options: RequestBugReportOptions = {},
): Promise<RequestBugReportResult> {
	// Fail-closed if no consent UI listener is mounted.
	if (consentListeners.size === 0) {
		return {
			ok: false,
			cancelled: true,
			error: "Bug report consent UI is not mounted",
		};
	}

	const collected: Partial<CollectedBugReportDiagnostics> =
		options.collectDefaults === false
			? {}
			: await collectBugReportDiagnostics();

	const payload = buildBugReportPayload({
		summary: input.summary,
		conversation_excerpt:
			input.conversation_excerpt ?? collected.conversation_excerpt,
		agent_logs: input.agent_logs ?? collected.agent_logs,
		app_logs: input.app_logs ?? collected.app_logs,
		client_meta: input.client_meta ?? collected.client_meta,
	});

	const decision = await new Promise<
		{ approved: true; payload: BugReportPayload } | { approved: false }
	>((resolve) => {
		let settled = false;
		const req: BugReportConsentRequest = {
			id: `bug-consent-${++requestCounter}`,
			payload,
			approve: (approvedPayload) => {
				if (settled) return;
				settled = true;
				resolve({ approved: true, payload: approvedPayload });
			},
			cancel: () => {
				if (settled) return;
				settled = true;
				resolve({ approved: false });
			},
		};
		for (const listener of consentListeners) {
			listener(req);
		}
	});

	if (!decision.approved) {
		return { ok: false, cancelled: true };
	}

	const gatewayUrl = resolveBugReportGatewayUrl(options.gatewayUrl);
	const authToken = resolveBugReportAuthToken(options.authToken);

	return submitBugReport(decision.payload, {
		gatewayUrl,
		authToken,
		userConsent: true,
		fetchImpl: options.fetchImpl,
	});
}

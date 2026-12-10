import { activeCharacterCard } from "../character-greeting";
import { type AppConfig, loadConfig } from "../config";
import { resolveEffectivePersonaForConfig } from "../character-theme";
import { buildSystemPrompt } from "../persona";
import { selectPromptAppContexts, useAppStore } from "../../stores/app";
import { useChatStore } from "../../stores/chat";
import { emitWebEvent } from "./event-bus";
import { buildVivariCodexDeveloperInstructions } from "./vivari-adk-skills";
export { buildVivariCodexDeveloperInstructions };
import {
	type CodexAppServerLike,
	type VivariCodexEngine,
	type VivariCodexTurnRecord,
	type VivariGuestLike,
	type VivariLoginSession,
	type VivariTurnScreenContext,
	bindVivariCodexAuthLifecycle,
	createVivariCodexEngine,
	createVivariGuestExecutor,
} from "./vivari-codex-engine";
import { getVivariCodexBridge, setVivariCodexBridge } from "./web-engine-select";
import {
	getWebAuthenticatedUserId,
	WEB_REMOTE_KEY_STORAGE_KEY,
} from "./web-auth";

export interface VivariCodexAssets {
	createWasmAppServer?: (token: string) => CodexAppServerLike;
	loadGuest?: () => Promise<VivariGuestLike>;
}

export function getWebLoginSession(): VivariLoginSession | null {
	let token: string | null = null;
	if (typeof localStorage !== "undefined") {
		token = localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)?.trim() || null;
	}
	token ??= loadConfig()?.naiaKey?.trim() || null;
	if (!token) return null;
	// Public account id for switch detection only. The token value is never
	// copied anywhere else: it travels solely into `createAppServer`.
	const accountId = getWebAuthenticatedUserId()?.trim() || undefined;
	return accountId ? { token, accountId } : { token };
}

/**
 * Shell-side turn ledger for usage comparison. In-memory only (never
 * persisted, never sent): entries carry the public request id, engine/origin
 * labels, outcome, and document-tool use — no token, no account id, no text.
 */
const VIVARI_CODEX_TURN_RECORD_LIMIT = 200;

const vivariCodexTurnRecords: VivariCodexTurnRecord[] = [];

function copyTurnRecord(record: VivariCodexTurnRecord): VivariCodexTurnRecord {
	return {
		...record,
		...(record.gatewayRequestIds ? { gatewayRequestIds: [...record.gatewayRequestIds] } : {}),
	};
}

export function recordVivariCodexTurn(record: VivariCodexTurnRecord): void {
	vivariCodexTurnRecords.push(copyTurnRecord(record));
	while (vivariCodexTurnRecords.length > VIVARI_CODEX_TURN_RECORD_LIMIT) {
		vivariCodexTurnRecords.shift();
	}
}

export function listVivariCodexTurnRecords(): VivariCodexTurnRecord[] {
	return vivariCodexTurnRecords.map(copyTurnRecord);
}

/** Unit tests only: drop all buffered turn records. */
export function clearVivariCodexTurnRecordsForTests(): void {
	vivariCodexTurnRecords.length = 0;
}

export function buildVivariCodexBaseInstructions(
	config?: Partial<AppConfig> | null,
): string | null {
	const cfg = config === undefined ? loadConfig() : config;
	if (!cfg || cfg.personaDisabled === true) return null;
	const agentName = cfg.agentName?.trim() || "나이아";
	const effective = resolveEffectivePersonaForConfig(
		cfg,
		cfg.userName,
		cfg.locale,
	);
	const systemPrompt = buildSystemPrompt(
		effective.persona,
		{
			agentName,
			userName: cfg.userName?.trim() || undefined,
			honorific: cfg.honorific?.trim() || undefined,
			speechStyle: cfg.speechStyle?.trim() || undefined,
			locale: cfg.locale?.trim() || undefined,
		},
		effective.personaDisabled,
	);
	const identityGuard = [
		`You are ${agentName}, the user's personal AI assistant.`,
		`Always respond in character as ${agentName}.`,
		"Never introduce or identify yourself as Codex, OpenAI Codex, or a generic coding agent.",
	].join(" ");
	return `${identityGuard}\n\n${systemPrompt}`.trim();
}

export function buildVivariCodexScreenContext(): VivariTurnScreenContext | null {
	const state = useAppStore.getState();
	const cfg = loadConfig();
	const appContexts = selectPromptAppContexts(
		state,
		!cfg?.personaDisabled && !!activeCharacterCard(cfg),
	);
	if (!state.activeApp && appContexts.length === 0) return null;
	return {
		activeApp: state.activeApp,
		appContexts,
	};
}

export function installVivariCodexEngine(
	assets: VivariCodexAssets,
	target: Parameters<typeof bindVivariCodexAuthLifecycle>[1] = window,
): { engine: VivariCodexEngine; dispose: () => void } {
	const { createWasmAppServer, loadGuest } = assets;
	if (!createWasmAppServer || !loadGuest) {
		throw new Error("vivari_codex_assets_missing");
	}
	let guest: Promise<VivariGuestLike> | null = null;
	const engine = createVivariCodexEngine({
		origin: "wasm",
		createAppServer: createWasmAppServer,
		getSession: getWebLoginSession,
		getConversationId: () => useChatStore.getState().localSessionId,
		emit: (event, payload) => emitWebEvent(event, payload),
		buildBaseInstructions: () => buildVivariCodexBaseInstructions(),
		buildInstructions: () => buildVivariCodexDeveloperInstructions(),
		getScreenContext: () => buildVivariCodexScreenContext(),
		onTurnRecord: recordVivariCodexTurn,
		codeExecutor: async (requestJson) => {
			guest ??= loadGuest().catch((err) => {
				guest = null;
				throw err;
			});
			return createVivariGuestExecutor({ guest: await guest })(requestJson);
		},
	});
	setVivariCodexBridge(engine);
	const unbind = bindVivariCodexAuthLifecycle(engine, target);
	return {
		engine,
		dispose: () => {
			unbind();
			engine.dispose();
			if (getVivariCodexBridge() === engine) setVivariCodexBridge(null);
		},
	};
}

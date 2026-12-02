import { Logger } from "../logger";
import {
	AGENT_RUNTIME_DEFAULT_SESSION_ID,
	AGENT_RUNTIME_KIND,
	AGENT_RUNTIME_NAME,
	AGENT_RUNTIME_SHELL_KIND,
} from "./agent-runtime-brand";

export type VivariSessionStatus =
	| "idle"
	| "running"
	| "waiting_approval"
	| "exited"
	| "error";

export type VivariSessionKind =
	| typeof AGENT_RUNTIME_KIND
	| typeof AGENT_RUNTIME_SHELL_KIND;

export type VivariSessionEventKind =
	| "turn_start"
	| "turn_started"
	| "reasoning"
	| "tool_call"
	| "tool_result"
	| "file_change"
	| "command"
	| "gateway_request"
	| "workspace_rpc"
	| "code_exec"
	| "approval_request"
	| "turn_complete"
	| "stderr"
	| "error"
	| "guest_exited";

export interface VivariSessionEvent {
	id: string;
	timestamp: number;
	kind: VivariSessionEventKind;
	summary: string;
	detail?: string;
}

export interface VivariAgentSession {
	id: string;
	name: string;
	kind: VivariSessionKind;
	status: VivariSessionStatus;
	turnCount: number;
	startedAt: number | null;
	lastEventAt: number | null;
	activeRequestId: string | null;
	events: readonly VivariSessionEvent[];
}

export interface VivariSessionSnapshot {
	status: VivariSessionStatus;
	activeRequestId: string | null;
	turnCount: number;
	startedAt: number | null;
	lastEventAt: number | null;
	canCancel: boolean;
	events: readonly VivariSessionEvent[];
	selectedSessionId: string;
	sessions: readonly VivariAgentSession[];
}

export interface RecordVivariSessionEventInput {
	kind: VivariSessionEventKind;
	summary: string;
	detail?: string;
	timestamp?: number;
	sessionId?: string;
}

export interface UpsertVivariSessionInput {
	id: string;
	name?: string;
	kind?: VivariSessionKind;
	status?: VivariSessionStatus;
	turnCount?: number;
	startedAt?: number | null;
	lastEventAt?: number | null;
	activeRequestId?: string | null;
}

export const DEFAULT_VIVARI_SESSION_ID = AGENT_RUNTIME_DEFAULT_SESSION_ID;
const DEFAULT_VIVARI_SESSION_NAME = AGENT_RUNTIME_NAME;
const MAX_EVENTS = 200;

const SECRET_PATTERN =
	/\b(Bearer\s+[A-Za-z0-9._-]+|naia_[A-Za-z0-9._-]+|sk-[A-Za-z0-9._-]+)\b/gi;

export function sanitizeVivariMonitorText(
	input: string,
	maxLength = 200,
): string {
	const cleaned = input
		.replace(SECRET_PATTERN, "[REDACTED]")
		.replace(/\s+/g, " ")
		.trim();
	if (cleaned.length <= maxLength) return cleaned;
	return `${cleaned.slice(0, Math.max(0, maxLength - 1))}…`;
}

function createPrimarySession(): VivariAgentSession {
	return {
		id: DEFAULT_VIVARI_SESSION_ID,
		name: DEFAULT_VIVARI_SESSION_NAME,
		kind: AGENT_RUNTIME_KIND,
		status: "idle",
		turnCount: 0,
		startedAt: null,
		lastEventAt: null,
		activeRequestId: null,
		events: [],
	};
}

function buildSnapshot(
	sessions: readonly VivariAgentSession[],
	selectedSessionId: string,
	canCancel: boolean,
): VivariSessionSnapshot {
	const primary =
		sessions.find((s) => s.id === DEFAULT_VIVARI_SESSION_ID) ??
		createPrimarySession();
	return {
		status: primary.status,
		activeRequestId: primary.activeRequestId,
		turnCount: primary.turnCount,
		startedAt: primary.startedAt,
		lastEventAt: primary.lastEventAt,
		canCancel,
		events: primary.events,
		selectedSessionId,
		sessions,
	};
}

function createInitialSnapshot(): VivariSessionSnapshot {
	return buildSnapshot([createPrimarySession()], DEFAULT_VIVARI_SESSION_ID, false);
}

let snapshot: VivariSessionSnapshot = createInitialSnapshot();
let cancelHandler: (() => void) | null = null;
let eventSeq = 0;
const listeners = new Set<() => void>();

function notify(): void {
	for (const listener of listeners) {
		try {
			listener();
		} catch (err) {
			Logger.debug("VivariSessionMonitor", "Subscriber error", {
				error: String(err),
			});
		}
	}
}

export function getVivariSessionSnapshot(): VivariSessionSnapshot {
	return snapshot;
}

export function subscribeVivariSession(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function selectVivariSession(sessionId: string): boolean {
	if (!snapshot.sessions.some((s) => s.id === sessionId)) return false;
	if (snapshot.selectedSessionId === sessionId) return true;
	snapshot = buildSnapshot(snapshot.sessions, sessionId, snapshot.canCancel);
	notify();
	return true;
}

export function upsertVivariSession(
	input: UpsertVivariSessionInput,
): VivariAgentSession {
	const idx = snapshot.sessions.findIndex((s) => s.id === input.id);
	let updated: VivariAgentSession;
	let nextSessions: VivariAgentSession[];
	if (idx === -1) {
		updated = {
			id: input.id,
			name: input.name ?? input.id,
			kind: input.kind ?? "vivari-shell",
			status: input.status ?? "idle",
			turnCount: input.turnCount ?? 0,
			startedAt: input.startedAt ?? null,
			lastEventAt: input.lastEventAt ?? null,
			activeRequestId: input.activeRequestId ?? null,
			events: [],
		};
		nextSessions = [...snapshot.sessions, updated];
	} else {
		const prev = snapshot.sessions[idx];
		updated = {
			...prev,
			...(input.name !== undefined ? { name: input.name } : {}),
			...(input.kind !== undefined ? { kind: input.kind } : {}),
			...(input.status !== undefined ? { status: input.status } : {}),
			...(input.turnCount !== undefined ? { turnCount: input.turnCount } : {}),
			...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}),
			...(input.lastEventAt !== undefined
				? { lastEventAt: input.lastEventAt }
				: {}),
			...(input.activeRequestId !== undefined
				? { activeRequestId: input.activeRequestId }
				: {}),
		};
		nextSessions = snapshot.sessions.map((s, i) => (i === idx ? updated : s));
	}
	snapshot = buildSnapshot(
		nextSessions,
		snapshot.selectedSessionId,
		snapshot.canCancel,
	);
	notify();
	return updated;
}

export function recordVivariSessionEvent(
	input: RecordVivariSessionEventInput,
): VivariSessionEvent {
	const timestamp = input.timestamp ?? Date.now();
	const targetSessionId = input.sessionId ?? DEFAULT_VIVARI_SESSION_ID;
	const event: VivariSessionEvent = {
		id: `vivari-evt-${++eventSeq}`,
		timestamp,
		kind: input.kind,
		summary: sanitizeVivariMonitorText(input.summary, 240),
		...(input.detail !== undefined
			? { detail: sanitizeVivariMonitorText(input.detail, 400) }
			: {}),
	};

	const idx = snapshot.sessions.findIndex((s) => s.id === targetSessionId);
	let nextSessions: VivariAgentSession[];
	if (idx === -1) {
		const created: VivariAgentSession = {
			id: targetSessionId,
			name: targetSessionId,
			kind: "vivari-shell",
			status: "running",
			turnCount: 0,
			startedAt: timestamp,
			lastEventAt: timestamp,
			activeRequestId: null,
			events: [event],
		};
		nextSessions = [...snapshot.sessions, created];
	} else {
		nextSessions = snapshot.sessions.map((s, i) => {
			if (i !== idx) return s;
			const nextEvents =
				s.events.length >= MAX_EVENTS
					? [...s.events.slice(s.events.length - MAX_EVENTS + 1), event]
					: [...s.events, event];
			return {
				...s,
				lastEventAt: timestamp,
				events: nextEvents,
			};
		});
	}

	snapshot = buildSnapshot(
		nextSessions,
		snapshot.selectedSessionId,
		snapshot.canCancel,
	);
	notify();
	return event;
}

export function setVivariSessionState(
	patch: Partial<
		Pick<
			VivariSessionSnapshot,
			"status" | "activeRequestId" | "turnCount" | "startedAt" | "lastEventAt"
		>
	>,
	sessionId: string = DEFAULT_VIVARI_SESSION_ID,
): void {
	const idx = snapshot.sessions.findIndex((s) => s.id === sessionId);
	let nextSessions: VivariAgentSession[];
	if (idx === -1) {
		const created: VivariAgentSession = {
			id: sessionId,
			name: sessionId,
			kind:
				sessionId === DEFAULT_VIVARI_SESSION_ID
					? AGENT_RUNTIME_KIND
					: AGENT_RUNTIME_SHELL_KIND,
			status: patch.status ?? "idle",
			turnCount: patch.turnCount ?? 0,
			startedAt: patch.startedAt ?? null,
			lastEventAt: patch.lastEventAt ?? null,
			activeRequestId: patch.activeRequestId ?? null,
			events: [],
		};
		nextSessions = [...snapshot.sessions, created];
	} else {
		nextSessions = snapshot.sessions.map((s, i) =>
			i === idx ? { ...s, ...patch } : s,
		);
	}
	snapshot = buildSnapshot(
		nextSessions,
		snapshot.selectedSessionId,
		snapshot.canCancel,
	);
	notify();
}

export function registerVivariCancelHandler(
	handler: (() => void) | null,
): void {
	cancelHandler = handler;
	const nextCanCancel = handler !== null;
	if (snapshot.canCancel !== nextCanCancel) {
		snapshot = buildSnapshot(
			snapshot.sessions,
			snapshot.selectedSessionId,
			nextCanCancel,
		);
		notify();
	}
}

export function cancelActiveVivariTurn(): boolean {
	if (!cancelHandler) return false;
	const fn = cancelHandler;
	fn();
	return true;
}

export function resetVivariSessionForNewConversation(): void {
	const nextSessions = snapshot.sessions.map((s) =>
		s.id === DEFAULT_VIVARI_SESSION_ID
			? {
					...s,
					status: "idle" as const,
					turnCount: 0,
					startedAt: null,
					activeRequestId: null,
					events: [],
				}
			: s,
	);
	snapshot = buildSnapshot(
		nextSessions,
		snapshot.selectedSessionId,
		snapshot.canCancel,
	);
	notify();
}

export function resetVivariSessionMonitorForTests(): void {
	cancelHandler = null;
	eventSeq = 0;
	snapshot = createInitialSnapshot();
	notify();
}

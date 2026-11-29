export type VivariSessionStatus =
	| "idle"
	| "running"
	| "waiting_approval"
	| "exited"
	| "error";

export type VivariSessionEventKind =
	| "turn_start"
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

export interface VivariSessionSnapshot {
	status: VivariSessionStatus;
	activeRequestId: string | null;
	turnCount: number;
	startedAt: number | null;
	lastEventAt: number | null;
	canCancel: boolean;
	events: readonly VivariSessionEvent[];
}

export interface RecordVivariSessionEventInput {
	kind: VivariSessionEventKind;
	summary: string;
	detail?: string;
	timestamp?: number;
}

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

function createInitialSnapshot(): VivariSessionSnapshot {
	return {
		status: "idle",
		activeRequestId: null,
		turnCount: 0,
		startedAt: null,
		lastEventAt: null,
		canCancel: false,
		events: [],
	};
}

let snapshot: VivariSessionSnapshot = createInitialSnapshot();
let cancelHandler: (() => void) | null = null;
let eventSeq = 0;
const listeners = new Set<() => void>();

function notify(): void {
	for (const listener of listeners) {
		try {
			listener();
		} catch {
			// Ignore subscriber errors so monitor updates never break engine flow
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

export function recordVivariSessionEvent(
	input: RecordVivariSessionEventInput,
): VivariSessionEvent {
	const timestamp = input.timestamp ?? Date.now();
	const event: VivariSessionEvent = {
		id: `vivari-evt-${++eventSeq}`,
		timestamp,
		kind: input.kind,
		summary: sanitizeVivariMonitorText(input.summary, 240),
		...(input.detail !== undefined
			? { detail: sanitizeVivariMonitorText(input.detail, 400) }
			: {}),
	};
	const nextEvents =
		snapshot.events.length >= MAX_EVENTS
			? [...snapshot.events.slice(snapshot.events.length - MAX_EVENTS + 1), event]
			: [...snapshot.events, event];
	snapshot = {
		...snapshot,
		lastEventAt: timestamp,
		events: nextEvents,
	};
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
): void {
	snapshot = {
		...snapshot,
		...patch,
	};
	notify();
}

export function registerVivariCancelHandler(
	handler: (() => void) | null,
): void {
	cancelHandler = handler;
	const nextCanCancel = handler !== null;
	if (snapshot.canCancel !== nextCanCancel) {
		snapshot = {
			...snapshot,
			canCancel: nextCanCancel,
		};
		notify();
	}
}

export function cancelActiveVivariTurn(): boolean {
	if (!cancelHandler) return false;
	const fn = cancelHandler;
	fn();
	return true;
}

export function resetVivariSessionMonitorForTests(): void {
	cancelHandler = null;
	eventSeq = 0;
	snapshot = createInitialSnapshot();
	notify();
}

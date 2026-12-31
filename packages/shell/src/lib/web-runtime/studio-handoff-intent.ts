export const STUDIO_HANDOFF_LOCK = "naia-web-studio-handoff";
export const STUDIO_HANDOFF_SEQ_KEY = "naia-web-studio-handoff-seq";
const MAX_HANDOFF_SEQ_TARGETS = 200;

export interface StudioHandoffSeqState {
	nextSeq: number;
	activeCommittedSeq: number;
	committedWriteSeq: number;
	resetCommittedSeq: number;
	targetCommittedSeq: Record<string, number>;
}

let fallbackHandoffSeqState: StudioHandoffSeqState = {
	nextSeq: 0,
	activeCommittedSeq: 0,
	committedWriteSeq: 0,
	resetCommittedSeq: 0,
	targetCommittedSeq: {},
};

let studioHandoffQueue: Promise<unknown> = Promise.resolve();

function emptySeqState(): StudioHandoffSeqState {
	return {
		nextSeq: 0,
		activeCommittedSeq: 0,
		committedWriteSeq: 0,
		resetCommittedSeq: 0,
		targetCommittedSeq: {},
	};
}

function toPositiveInt(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? Math.floor(value)
		: 0;
}

function normalizeSeqState(raw: unknown): StudioHandoffSeqState {
	if (!raw || typeof raw !== "object") {
		return emptySeqState();
	}
	const rec = raw as Record<string, unknown>;
	const nextSeq = toPositiveInt(rec.nextSeq);
	const activeCommittedSeq = toPositiveInt(rec.activeCommittedSeq);
	const committedWriteSeq = toPositiveInt(rec.committedWriteSeq);
	const resetCommittedSeq = toPositiveInt(rec.resetCommittedSeq);
	const targetCommittedSeq: Record<string, number> = {};
	if (
		rec.targetCommittedSeq &&
		typeof rec.targetCommittedSeq === "object" &&
		!Array.isArray(rec.targetCommittedSeq)
	) {
		for (const [k, v] of Object.entries(rec.targetCommittedSeq)) {
			const seq = toPositiveInt(v);
			if (seq > 0) {
				targetCommittedSeq[k] = seq;
			}
		}
	}
	return {
		nextSeq,
		activeCommittedSeq,
		committedWriteSeq,
		resetCommittedSeq,
		targetCommittedSeq,
	};
}

export function readHandoffSeqState(): StudioHandoffSeqState {
	try {
		if (typeof localStorage !== "undefined") {
			const raw = localStorage.getItem(STUDIO_HANDOFF_SEQ_KEY);
			if (raw === null) {
				return emptySeqState();
			}
			const parsed = normalizeSeqState(JSON.parse(raw));
			fallbackHandoffSeqState = parsed;
			return parsed;
		}
	} catch {
		// Fall through to in-memory state when localStorage is unavailable or corrupt.
	}
	return {
		nextSeq: fallbackHandoffSeqState.nextSeq,
		activeCommittedSeq: fallbackHandoffSeqState.activeCommittedSeq,
		committedWriteSeq: fallbackHandoffSeqState.committedWriteSeq,
		resetCommittedSeq: fallbackHandoffSeqState.resetCommittedSeq,
		targetCommittedSeq: { ...fallbackHandoffSeqState.targetCommittedSeq },
	};
}

export function writeHandoffSeqState(state: StudioHandoffSeqState): void {
	const entries = Object.entries(state.targetCommittedSeq);
	if (entries.length > MAX_HANDOFF_SEQ_TARGETS) {
		entries.sort((a, b) => b[1] - a[1]);
		state.targetCommittedSeq = Object.fromEntries(
			entries.slice(0, MAX_HANDOFF_SEQ_TARGETS),
		);
	}
	fallbackHandoffSeqState = {
		nextSeq: state.nextSeq,
		activeCommittedSeq: state.activeCommittedSeq,
		committedWriteSeq: state.committedWriteSeq,
		resetCommittedSeq: state.resetCommittedSeq,
		targetCommittedSeq: { ...state.targetCommittedSeq },
	};
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.setItem(STUDIO_HANDOFF_SEQ_KEY, JSON.stringify(state));
		}
	} catch {
		// In-memory state already updated.
	}
}

export function readHandoffWriteEpoch(): number {
	return readHandoffSeqState().committedWriteSeq;
}

export function withStudioHandoffLock<T>(
	task: () => Promise<T>,
): Promise<T> {
	const run = (): Promise<T> => {
		const result = studioHandoffQueue.then(task, task);
		studioHandoffQueue = result.catch(() => {});
		return result;
	};
	try {
		const locks = globalThis.navigator?.locks;
		if (typeof locks?.request === "function") {
			return locks
				.request(STUDIO_HANDOFF_LOCK, run)
				.then((result) => result as T);
		}
	} catch {
		// Fall through to in-process tail queue.
	}
	return run();
}

export async function claimStudioHandoffSeq(): Promise<number> {
	return withStudioHandoffLock(async () => {
		const seqState = readHandoffSeqState();
		const seq = seqState.nextSeq + 1;
		seqState.nextSeq = seq;
		writeHandoffSeqState(seqState);
		return seq;
	});
}

export function recordCommittedSeq(
	seqState: StudioHandoffSeqState,
	seq: number,
	targetKeys: ReadonlyArray<string>,
	updateActive: boolean,
	isReset = false,
): void {
	if (seq > seqState.nextSeq) seqState.nextSeq = seq;
	for (const key of targetKeys) {
		if (!key) continue;
		const prev = seqState.targetCommittedSeq[key] ?? 0;
		if (seq > prev) seqState.targetCommittedSeq[key] = seq;
	}
	if (updateActive && seq > seqState.activeCommittedSeq) {
		seqState.activeCommittedSeq = seq;
	}
	if (isReset && seq > seqState.resetCommittedSeq) {
		seqState.resetCommittedSeq = seq;
		if (seq > seqState.activeCommittedSeq) {
			seqState.activeCommittedSeq = seq;
		}
	}
	// Advance committedWriteSeq before persisting so any queued pre-intent
	// config/ui-config writes are skipped inside WEB_CONFIG_WRITE_LOCK instead
	// of overwriting this commit.
	seqState.committedWriteSeq = (seqState.committedWriteSeq ?? 0) + 1;
	writeHandoffSeqState(seqState);
}

export interface IntentCommitOptions {
	claimedSeq?: number;
	targetKeys?: ReadonlyArray<string>;
	updateActive?: boolean;
	isReset?: boolean;
}

export function recordUserSelectionIntentSync(
	targetKeys: ReadonlyArray<string> = [],
	options?: { updateActive?: boolean; isReset?: boolean },
): number {
	const seqState = readHandoffSeqState();
	const seq = seqState.nextSeq + 1;
	recordCommittedSeq(
		seqState,
		seq,
		targetKeys,
		options?.updateActive ?? false,
		options?.isReset ?? false,
	);
	return seq;
}

export function buildSelectionTargetKeys(ids: {
	cardId?: string;
	themeId?: string;
	assetId?: string;
	showcaseId?: string;
	nvaUrl?: string;
	name?: string;
}): string[] {
	const keys: string[] = [];
	if (ids.cardId) keys.push(`slot:${ids.cardId}`);
	if (ids.themeId) keys.push(`theme:${ids.themeId}`);
	if (ids.showcaseId) keys.push(`showcase:${ids.showcaseId}`);
	if (ids.assetId) keys.push(`asset:${ids.assetId}`);
	if (ids.nvaUrl) keys.push(`url:${ids.nvaUrl}`);
	if (ids.name) keys.push(`name:${ids.name.trim().toLowerCase()}`);
	return keys;
}

export async function commitUserSelectionIntent<T>(
	options: IntentCommitOptions,
	task: (seq: number) => Promise<T> | T,
): Promise<{ committed: true; seq: number; value: T } | { committed: false; seq: number }> {
	const hasPreclaimed =
		typeof options.claimedSeq === "number" &&
		Number.isFinite(options.claimedSeq) &&
		options.claimedSeq > 0;
	const claimedSeq = hasPreclaimed
		? Math.floor(options.claimedSeq!)
		: await claimStudioHandoffSeq();

	return withStudioHandoffLock(async () => {
		const seqState = readHandoffSeqState();
		if (hasPreclaimed) {
			if (claimedSeq < seqState.resetCommittedSeq) {
				return { committed: false as const, seq: claimedSeq };
			}
			if (options.updateActive && claimedSeq < seqState.activeCommittedSeq) {
				return { committed: false as const, seq: claimedSeq };
			}
			const latestTargetSeq = (options.targetKeys ?? []).reduce(
				(max, key) => Math.max(max, seqState.targetCommittedSeq[key] ?? 0),
				0,
			);
			if (claimedSeq < latestTargetSeq) {
				return { committed: false as const, seq: claimedSeq };
			}
		}
		recordCommittedSeq(
			seqState,
			claimedSeq,
			options.targetKeys ?? [],
			options.updateActive ?? false,
			options.isReset ?? false,
		);
		const value = await task(claimedSeq);
		return { committed: true as const, seq: claimedSeq, value };
	});
}

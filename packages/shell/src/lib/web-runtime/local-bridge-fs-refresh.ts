/**
 * Filesystem-switch ADK refresh (single-ADK-root lifecycle leaf).
 *
 * This module is intentionally dependency-free at the top level: both
 * `local-bridge-lifecycle.ts` and `agent-bridge.ts` import it statically
 * without creating an import cycle. The heavier `web-adk` graph is loaded
 * lazily so the boot entry chunk keeps its gzip budget.
 */
export type AdkFsMode = "bridge" | "opfs";

/** Monotonic counter of bridge connect/disconnect transitions. */
let fsSwitchSeq = 0;

export function getFsSwitchSeq(): number {
	return fsSwitchSeq;
}

export type FsSwitchListener = (seq: number, mode: AdkFsMode) => void;

const fsSwitchListeners = new Set<FsSwitchListener>();

export function subscribeAdkFsSwitch(listener: FsSwitchListener): () => void {
	fsSwitchListeners.add(listener);
	return () => {
		fsSwitchListeners.delete(listener);
	};
}

/**
 * Re-evaluate the ADK startup state against the newly active filesystem
 * (`getWebFs()` resolves bridge/OPFS/MAS by priority) and notify subscribers
 * with the new monotonic sequence number.
 */
export async function refreshAdkSpaceOnFsSwitch(
	mode?: AdkFsMode,
): Promise<number> {
	fsSwitchSeq += 1;
	const seq = fsSwitchSeq;
	let resolvedMode = mode;
	if (!resolvedMode) {
		try {
			const { isLocalBridgeWebFsActive } = await import("./web-fs");
			resolvedMode = isLocalBridgeWebFsActive() ? "bridge" : "opfs";
		} catch {
			resolvedMode = "opfs";
		}
	}
	try {
		const { checkWebAdkStartup } = await import("./web-adk");
		await checkWebAdkStartup();
	} catch {
		// Best-effort: subscribers still observe the generation bump below.
	}
	for (const listener of [...fsSwitchListeners]) {
		try {
			listener(seq, resolvedMode);
		} catch {
			 // A failing subscriber must not break filesystem switching.
		}
	}
	return seq;
}

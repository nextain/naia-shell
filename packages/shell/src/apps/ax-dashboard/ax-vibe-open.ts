export const AX_OPEN_VIBE_EVENT = "naia-ax-open-vibe";

let pendingAxVibePath: string | null = null;

export function requestAxVibeOpen(path: string): void {
	const trimmed = path.trim();
	if (!trimmed) return;
	pendingAxVibePath = trimmed;
	if (typeof window !== "undefined") {
		window.dispatchEvent(
			new CustomEvent(AX_OPEN_VIBE_EVENT, {
				detail: { path: trimmed },
			}),
		);
	}
}

export function consumePendingAxVibePath(): string | null {
	const next = pendingAxVibePath;
	pendingAxVibePath = null;
	return next;
}

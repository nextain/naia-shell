export interface StreamDeltaBatch {
	text: string;
	thinking: string;
}

export interface StreamDeltaBatcherOptions {
	onFlush: (batch: StreamDeltaBatch) => void;
	scheduleFrame?: (callback: () => void) => number;
	cancelFrame?: (frameId: number) => void;
}

export interface StreamDeltaBatcher {
	pushText(delta: string): void;
	pushThinking(delta: string): void;
	peekText(): string;
	flush(): void;
	reset(): void;
	hasPending(): boolean;
}

/**
 * Coalesces high-frequency streaming text/thinking deltas into at most one
 * flush per animation frame (with setTimeout fallback outside browser frames).
 * Call `flush()` synchronously on terminal events (finish/error/cancel/tool).
 */
export function createStreamDeltaBatcher(
	options: StreamDeltaBatcherOptions,
): StreamDeltaBatcher {
	const schedule =
		options.scheduleFrame ??
		((cb: () => void) =>
			typeof requestAnimationFrame === "function"
				? requestAnimationFrame(() => cb())
				: (setTimeout(cb, 16) as unknown as number));
	const cancel =
		options.cancelFrame ??
		((id: number) => {
			if (typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(id);
			} else {
				clearTimeout(id);
			}
		});

	let pendingText = "";
	let pendingThinking = "";
	let frameId: number | null = null;

	const ensureScheduled = () => {
		if (frameId !== null) return;
		frameId = schedule(() => {
			frameId = null;
			flush();
		});
	};

	const flush = () => {
		if (frameId !== null) {
			cancel(frameId);
			frameId = null;
		}
		if (!pendingText && !pendingThinking) return;
		const batch: StreamDeltaBatch = {
			text: pendingText,
			thinking: pendingThinking,
		};
		pendingText = "";
		pendingThinking = "";
		options.onFlush(batch);
	};

	const reset = () => {
		if (frameId !== null) {
			cancel(frameId);
			frameId = null;
		}
		pendingText = "";
		pendingThinking = "";
	};

	return {
		pushText(delta: string) {
			if (!delta) return;
			pendingText += delta;
			ensureScheduled();
		},
		pushThinking(delta: string) {
			if (!delta) return;
			pendingThinking += delta;
			ensureScheduled();
		},
		peekText() {
			return pendingText;
		},
		flush,
		reset,
		hasPending() {
			return pendingText.length > 0 || pendingThinking.length > 0;
		},
	};
}

/**
 * Handoff of the current lesson document to the service worker, which serves
 * it back as a normal same-origin HTTP subframe with its own isolating CSP.
 * A `blob:`/`srcdoc` frame would inherit the shell WEB_CSP and its inline
 * scripts would stay blocked in the production web build, so the web build
 * must use this route (dev/test fall back to a blob URL, where no shell CSP
 * is enforced).
 */
export const AX_PREVIEW_ROUTE = "__ax_preview/";
const AX_PREVIEW_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const CONTROLLER_WAIT_MS = 10_000;
const WORKER_ROUNDTRIP_MS = 10_000;

export interface PreviewHandoffOptions {
	readyTimeoutMs?: number;
	roundtripMs?: number;
	totalTimeoutMs?: number;
}

export type PreviewHandoffReason =
	| "unsupported"
	| "bad-token"
	| "register-timeout"
	| "no-controller"
	| "ack-timeout"
	| "ack-rejected"
	| "error";

export type PreviewHandoffResult =
	| { ok: true }
	| { ok: false; reason: PreviewHandoffReason };

function defaultMode(): string {
	try {
		return import.meta.env.MODE ?? "";
	} catch {
		return "";
	}
}

export function isWebPreviewMode(mode: string = defaultMode()): boolean {
	return mode === "web";
}

export function shouldUseServiceWorkerPreview(mode: string = defaultMode()): boolean {
	if (!isWebPreviewMode(mode)) return false;
	try {
		return (
			typeof navigator !== "undefined" && "serviceWorker" in navigator
		);
	} catch {
		return false;
	}
}

/** Desktop (Tauri) host: its frame policy never allowed `blob:`, so the
 * desktop path must stay on `srcdoc` instead of object URLs. */
export function isTauriPreviewHost(): boolean {
	try {
		if (typeof window === "undefined") return false;
		return (
			"__TAURI_INTERNALS__" in window || "__TAURI__" in window
		);
	} catch {
		return false;
	}
}

/** Subscribe to service-worker replacement; the returned function unsubscribes. */
export function onPreviewWorkerChange(listener: () => void): () => void {
	const noop = () => {};
	try {
		if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
			return noop;
		}
		navigator.serviceWorker.addEventListener("controllerchange", listener);
		return () => {
			try {
				navigator.serviceWorker.removeEventListener(
					"controllerchange",
					listener,
				);
			} catch {
				// Unsubscribe is best effort.
			}
		};
	} catch {
		return noop;
	}
}

export function buildPreviewUrl(basePath: string, token: string): string {
	const base = basePath.endsWith("/") ? basePath : `${basePath}/`;
	return `${base}${AX_PREVIEW_ROUTE}${token}`;
}

function waitForController(timeoutMs: number): Promise<ServiceWorker | null> {
	const sw = navigator.serviceWorker;
	if (sw.controller) return Promise.resolve(sw.controller);
	if (timeoutMs <= 0) return Promise.resolve(null);
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			sw.removeEventListener("controllerchange", onChange);
			resolve(null);
		}, timeoutMs);
		const onChange = () => {
			clearTimeout(timer);
			sw.removeEventListener("controllerchange", onChange);
			resolve(sw.controller);
		};
		sw.addEventListener("controllerchange", onChange);
	});
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
	if (ms <= 0) return Promise.resolve(null);
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(null), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			() => {
				clearTimeout(timer);
				resolve(null);
			},
		);
	});
}

function sendMessageWithPort(
	controller: ServiceWorker,
	message: unknown,
	timeoutMs: number,
): Promise<{ ok: true; data: unknown } | { ok: false; reason: "ack-timeout" | "error" }> {
	if (timeoutMs <= 0) {
		return Promise.resolve({ ok: false, reason: "ack-timeout" });
	}
	return new Promise((resolve) => {
		const channel = new MessageChannel();
		let settled = false;
		const closePort1 = () => {
			channel.port1.onmessage = null;
			channel.port1.onmessageerror = null;
			try {
				channel.port1.close();
			} catch {
				// Best-effort port cleanup.
			}
		};
		const finish = (
			result:
				| { ok: true; data: unknown }
				| { ok: false; reason: "ack-timeout" | "error" },
		) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			closePort1();
			resolve(result);
		};
		const timer = setTimeout(() => {
			finish({ ok: false, reason: "ack-timeout" });
		}, timeoutMs);
		channel.port1.onmessage = (event) => {
			finish({ ok: true, data: event.data });
		};
		channel.port1.onmessageerror = () => {
			finish({ ok: false, reason: "error" });
		};
		try {
			controller.postMessage(message, [channel.port2]);
		} catch {
			try {
				channel.port2.close();
			} catch {
				// Best-effort port2 cleanup when transfer fails.
			}
			finish({ ok: false, reason: "error" });
		}
	});
}

async function postToWorkerWithStatus(
	message: unknown,
	options: PreviewHandoffOptions = {},
): Promise<{ ok: true; data: unknown } | { ok: false; reason: PreviewHandoffReason }> {
	const readyCapMs = options.readyTimeoutMs ?? CONTROLLER_WAIT_MS;
	const roundtripCapMs = options.roundtripMs ?? WORKER_ROUNDTRIP_MS;
	const totalBudgetMs =
		options.totalTimeoutMs ?? Math.max(readyCapMs, roundtripCapMs);
	const deadline = Date.now() + totalBudgetMs;
	const remainingMs = () => Math.max(0, deadline - Date.now());

	// Bound the registration wait once under the shared handoff deadline:
	// `serviceWorker.ready` never settles when registration itself failed.
	const ready = await withTimeout(
		Promise.resolve().then(() => navigator.serviceWorker.ready),
		Math.min(remainingMs(), readyCapMs),
	);
	if (ready === null) {
		return { ok: false, reason: "register-timeout" };
	}

	const controller = await waitForController(
		Math.min(remainingMs(), roundtripCapMs),
	);
	if (!controller) {
		return { ok: false, reason: "no-controller" };
	}

	return sendMessageWithPort(
		controller,
		message,
		Math.min(remainingMs(), roundtripCapMs),
	);
}

export async function putPreviewDocResult(
	token: string,
	html: string,
	mode?: string,
	options: PreviewHandoffOptions = {},
): Promise<PreviewHandoffResult> {
	try {
		if (!shouldUseServiceWorkerPreview(mode ?? defaultMode())) {
			return { ok: false, reason: "unsupported" };
		}
		if (!AX_PREVIEW_TOKEN_PATTERN.test(token)) {
			return { ok: false, reason: "bad-token" };
		}
		const response = await postToWorkerWithStatus(
			{
				type: "AX_PREVIEW_PUT",
				token,
				html,
			},
			options,
		);
		if (!response.ok) return response;
		const ack = response.data as { ok?: unknown } | null;
		if (ack?.ok !== true) return { ok: false, reason: "ack-rejected" };
		return { ok: true };
	} catch {
		return { ok: false, reason: "error" };
	}
}

export async function putPreviewDoc(
	token: string,
	html: string,
	mode?: string,
	options: PreviewHandoffOptions = {},
): Promise<boolean> {
	try {
		const result = await putPreviewDocResult(token, html, mode, options);
		return result.ok;
	} catch {
		return false;
	}
}

export async function deletePreviewDoc(
	token: string,
	mode?: string,
): Promise<void> {
	try {
		if (!shouldUseServiceWorkerPreview(mode ?? defaultMode())) return;
		await postToWorkerWithStatus({ type: "AX_PREVIEW_DELETE", token });
	} catch {
		// Best effort: worker entries are memory-only with a bounded size.
	}
}

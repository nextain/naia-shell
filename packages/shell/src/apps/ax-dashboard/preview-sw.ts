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

function defaultMode(): string {
	try {
		return import.meta.env.MODE ?? "";
	} catch {
		return "";
	}
}

export function shouldUseServiceWorkerPreview(mode: string = defaultMode()): boolean {
	if (mode !== "web") return false;
	try {
		return (
			typeof navigator !== "undefined" && "serviceWorker" in navigator
		);
	} catch {
		return false;
	}
}

export function buildPreviewUrl(basePath: string, token: string): string {
	const base = basePath.endsWith("/") ? basePath : `${basePath}/`;
	return `${base}${AX_PREVIEW_ROUTE}${token}`;
}

function waitForController(timeoutMs: number): Promise<ServiceWorker | null> {
	const sw = navigator.serviceWorker;
	if (sw.controller) return Promise.resolve(sw.controller);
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

async function postToWorker(message: unknown): Promise<unknown> {
	await navigator.serviceWorker.ready;
	const controller = await waitForController(CONTROLLER_WAIT_MS);
	if (!controller) return null;
	return new Promise((resolve) => {
		const channel = new MessageChannel();
		const timer = setTimeout(() => resolve(null), WORKER_ROUNDTRIP_MS);
		channel.port1.onmessage = (event) => {
			clearTimeout(timer);
			resolve(event.data);
		};
		try {
			controller.postMessage(message, [channel.port2]);
		} catch {
			clearTimeout(timer);
			resolve(null);
		}
	});
}

export async function putPreviewDoc(
	token: string,
	html: string,
	mode?: string,
): Promise<boolean> {
	try {
		if (!shouldUseServiceWorkerPreview(mode ?? defaultMode())) return false;
		if (!AX_PREVIEW_TOKEN_PATTERN.test(token)) return false;
		const ack = (await postToWorker({
			type: "AX_PREVIEW_PUT",
			token,
			html,
		})) as { ok?: unknown } | null;
		return ack?.ok === true;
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
		await postToWorker({ type: "AX_PREVIEW_DELETE", token });
	} catch {
		// Best effort: worker entries are memory-only with a bounded size.
	}
}

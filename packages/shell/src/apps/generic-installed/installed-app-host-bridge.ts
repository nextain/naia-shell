import { isPaidStoreOnlyApp } from "../../lib/app-catalog-ids";
import { getLocale } from "../../lib/i18n";
import { Logger } from "../../lib/logger";
import {
	getWebAuthenticatedUserId,
	WEB_REMOTE_KEY_STORAGE_KEY,
	WEB_REMOTE_USER_ID_STORAGE_KEY,
} from "../../lib/web-runtime/web-auth";
import {
	MAX_APP_STORAGE_KEY_CHARS,
	MAX_APP_STORAGE_VALUE_CHARS,
	getInstalledAppStorage,
} from "./installed-app-storage";

export const INSTALLED_APP_ASK_EVENT = "naia:installed-app:ask";
export const INSTALLED_APP_RESPONSE_EVENT = "naia:installed-app:response";
export const INSTALLED_APP_ASK_ABORT_EVENT = "naia:installed-app:ask-abort";
export const INSTALLED_APP_SPEAK_EVENT = "naia:installed-app:speak";
export const INSTALLED_APP_CANCEL_EVENT = "naia:installed-app:cancel";
export const INSTALLED_APP_SPEECH_RESULT_EVENT =
	"naia:installed-app:speech-result";
const CHILD_ASK = "naia-app:ask";
const CHILD_REPLY = "naia-app:response";
const CHILD_LOCALE = "naia-app:locale";
const CHILD_STORAGE = "naia-app:storage";
const CHILD_STORAGE_RESULT = "naia-app:storage-result";
const MAX_PROMPT_LENGTH = 9_000;

function validRequestId(value: unknown): value is string {
	return typeof value === "string" && /^[\w-]{1,100}$/.test(value);
}

export interface InstalledAppHostBridgeOptions {
	accountId?: string;
}

/** Permission-scoped iframe to Shell requests. */
export function installInstalledAppHostBridge(
	frame: HTMLIFrameElement,
	frameSrc: string,
	appId: string,
	permissions: readonly string[],
	options?: InstalledAppHostBridgeOptions,
): () => void {
	const isPaidApp = isPaidStoreOnlyApp(appId);
	const boundAccountId = isPaidApp
		? options?.accountId !== undefined
			? options.accountId.trim() || undefined
			: getWebAuthenticatedUserId()
		: undefined;
	let paidHandleStale = false;
	const checkPaidStorageAuth = (): "ok" | "unauthorized" | "auth_required" => {
		if (!isPaidApp) return "ok";
		const liveAccountId = getWebAuthenticatedUserId();
		if (paidHandleStale || liveAccountId !== boundAccountId) {
			paidHandleStale = true;
			return "unauthorized";
		}
		if (!boundAccountId) {
			return "auth_required";
		}
		return "ok";
	};
	const target = frame.contentWindow;
	if (!target) return () => {};
	let origin: string;
	try {
		origin = new URL(frameSrc).origin;
	} catch {
		return () => {};
	}
	const isOpaqueSandbox = () => {
		const sb = frame.getAttribute("sandbox") ?? "";
		return sb.length > 0 && !/\ballow-same-origin\b/i.test(sb);
	};
	Logger.debug("InstalledAppHostBridge", "install", { appId, permissions });
	const pendingReplies = new Map<string, ReturnType<typeof setTimeout>>();
	const pendingSpeech = new Map<string, ReturnType<typeof setTimeout>>();
	const send = (message: object) =>
		target.postMessage(message, isOpaqueSandbox() ? "*" : origin);
	const settle = (pending: Map<string, ReturnType<typeof setTimeout>>, id: string) => {
		const timer = pending.get(id);
		if (!timer) return false;
		clearTimeout(timer);
		pending.delete(id);
		return true;
	};

	const postLocale = () =>
		permissions.includes("locale") && send({ type: CHILD_LOCALE, locale: getLocale() });

	// R11: sandboxed apps cannot open their own IndexedDB; the shell stores
	// their data in its own database under this app id (free apps) or
	// account + app id (paid store-only apps).
	const handleStorage = async (message: {
		id: string;
		op?: unknown;
		key?: unknown;
		value?: unknown;
	}) => {
		const reply = (body: object) =>
			send({ type: CHILD_STORAGE_RESULT, id: message.id, ...body });
		if (!permissions.includes("storage")) {
			reply({ ok: false, error: "permission_denied" });
			return;
		}
		const authStatus = checkPaidStorageAuth();
		if (authStatus !== "ok") {
			reply({ ok: false, error: authStatus });
			return;
		}
		const storage = getInstalledAppStorage();
		const op = message.op;
		const key = message.key;
		const validKey =
			typeof key === "string" &&
			key.length > 0 &&
			key.length <= MAX_APP_STORAGE_KEY_CHARS;
		try {
			if (op === "keys") {
				const keys = await storage.keys(appId, boundAccountId);
				const postAuth = checkPaidStorageAuth();
				if (postAuth !== "ok") {
					reply({ ok: false, error: postAuth });
					return;
				}
				reply({ ok: true, keys });
				return;
			}
			if (!validKey) {
				reply({ ok: false, error: "invalid_key" });
				return;
			}
			if (op === "get") {
				const value = (await storage.get(appId, key, boundAccountId)) ?? null;
				const postAuth = checkPaidStorageAuth();
				if (postAuth !== "ok") {
					reply({ ok: false, error: postAuth });
					return;
				}
				reply({ ok: true, value });
			} else if (op === "delete") {
				await storage.delete(appId, key, boundAccountId);
				const postAuth = checkPaidStorageAuth();
				if (postAuth !== "ok") {
					reply({ ok: false, error: postAuth });
					return;
				}
				reply({ ok: true });
			} else if (op === "set") {
				let size: number;
				try {
					size = JSON.stringify(message.value ?? null).length;
				} catch {
					reply({ ok: false, error: "invalid_value" });
					return;
				}
				if (size > MAX_APP_STORAGE_VALUE_CHARS) {
					reply({ ok: false, error: "too_large" });
					return;
				}
				await storage.set(appId, key, message.value ?? null, boundAccountId);
				const postAuth = checkPaidStorageAuth();
				if (postAuth !== "ok") {
					reply({ ok: false, error: postAuth });
					return;
				}
				reply({ ok: true });
			} else {
				reply({ ok: false, error: "invalid_op" });
			}
		} catch (err) {
			const name = (err as { name?: string })?.name;
			Logger.warn("InstalledAppHostBridge", "storage failed", {
				appId,
				op: String(op),
				err: String(err),
			});
			reply({
				ok: false,
				error: name === "QuotaExceededError" ? "quota_exceeded" : "unavailable",
			});
		}
	};
	const onLoad = () => postLocale();
	const onMessage = (event: MessageEvent) => {
		const expectedEventOrigin = isOpaqueSandbox() ? "null" : origin;
		if (
			event.source !== target ||
			event.origin !== expectedEventOrigin
		)
			return;
		const message = event.data;
		if (!message || typeof message !== "object") return;
		if (message.type === "naia-app:ready" && message.appId === appId) {
			postLocale();
			return;
		}
		if (
			message.type === "naia-app:speak" ||
			message.type === "naia-app:speak-cancel"
		) {
			if (
				message.appId !== appId ||
				!validRequestId(message.id)
			)
				return;
			if (!permissions.includes("speech")) {
				send({ type: "naia-app:speech-result", id: message.id, status: "failed", error: "permission_denied" });
				return;
			}
			if (message.type === "naia-app:speak-cancel") {
				if (pendingSpeech.has(message.id))
					window.dispatchEvent(
						new CustomEvent(INSTALLED_APP_CANCEL_EVENT, {
							detail: { appId, requestId: message.id },
						}),
					);
				return;
			}
			if (pendingSpeech.has(message.id)) {
				send({ type: "naia-app:speech-result", id: message.id, status: "failed", error: "duplicate_id" });
				return;
			}
			if (
				typeof message.text !== "string" ||
				!message.text.trim() ||
				message.text.length > 2000
			) {
				send({ type: "naia-app:speech-result", id: message.id, status: "failed", error: "invalid_text" });
				return;
			}
			pendingSpeech.set(message.id, setTimeout(() => {
				if (!settle(pendingSpeech, message.id)) return;
				window.dispatchEvent(new CustomEvent(INSTALLED_APP_CANCEL_EVENT, { detail: { appId, requestId: message.id } }));
				send({ type: "naia-app:speech-result", id: message.id, status: "failed", error: "timeout" });
			}, 120_000));
			window.dispatchEvent(
				new CustomEvent(INSTALLED_APP_SPEAK_EVENT, {
					detail: {
						requestId: message.id,
						generation: 0,
						page: 1,
						appId,
						text: message.text,
					},
				}),
			);
			return;
		}
		if (message.type === CHILD_STORAGE) {
			if (message.appId !== appId || !validRequestId(message.id)) return;
			void handleStorage(message);
			return;
		}
		if (message.type !== CHILD_ASK) return;
		if (message.appId !== appId || !validRequestId(message.id))
			return;
		if (!permissions.includes("model.ask")) {
			send({ type: CHILD_REPLY, id: message.id, text: "", error: "permission_denied" });
			return;
		}
		if (pendingReplies.has(message.id)) {
			send({ type: CHILD_REPLY, id: message.id, text: "", error: "duplicate_id" });
			return;
		}
		if (
			typeof message.prompt !== "string" ||
			message.prompt.trim().length === 0 ||
			message.prompt.length > MAX_PROMPT_LENGTH
		) {
			send({ type: CHILD_REPLY, id: message.id, text: "", error: "invalid_prompt" });
			return;
		}
		pendingReplies.set(message.id, setTimeout(() => {
			if (settle(pendingReplies, message.id)) {
				send({ type: CHILD_REPLY, id: message.id, text: "", error: "timeout" });
				window.dispatchEvent(new CustomEvent(INSTALLED_APP_ASK_ABORT_EVENT, { detail: { appId, requestId: message.id } }));
			}
		}, 120_000));
		send({ type: "naia-app:accepted", id: message.id });
		try {
			window.dispatchEvent(
				new CustomEvent(INSTALLED_APP_ASK_EVENT, {
					detail: { appId, requestId: message.id, prompt: message.prompt },
				}),
			);
		} catch (err) {
			if (settle(pendingReplies, message.id)) {
				send({
					type: CHILD_REPLY,
					id: message.id,
					text: "",
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	};
	const onShellLocale = () => postLocale();
	const onReply = (event: Event) => {
		const detail = (
			event as CustomEvent<{
				appId?: string;
				requestId?: string;
				text?: string;
				error?: string;
			}>
		).detail;
		if (
			!detail ||
			detail.appId !== appId ||
			!validRequestId(detail.requestId) ||
			!pendingReplies.has(detail.requestId)
		)
			return;
		settle(pendingReplies, detail.requestId);
		send({
			type: CHILD_REPLY,
			id: detail.requestId,
			text: (detail.text ?? "").slice(0, 30_000),
			error: detail.error,
		});
	};

	const onSpeechResult = (event: Event) => {
		const detail = (
			event as CustomEvent<{ appId?: string; requestId?: string; status?: string; error?: string }>
		).detail;
		if (
			!detail ||
			detail.appId !== appId ||
			!validRequestId(detail.requestId) ||
			!settle(pendingSpeech, detail.requestId)
		)
			return;
		send({
			type: "naia-app:speech-result",
			id: detail.requestId,
			status: detail.status,
			error: detail.error,
		});
	};
	const onAuthChanged = () => {
		if (isPaidApp) paidHandleStale = true;
	};
	const onAuthStorage = (event: StorageEvent) => {
		if (
			isPaidApp &&
			(event.key === null ||
				event.key === WEB_REMOTE_KEY_STORAGE_KEY ||
				event.key === WEB_REMOTE_USER_ID_STORAGE_KEY)
		) {
			paidHandleStale = true;
		}
	};
	frame.addEventListener("load", onLoad);
	window.addEventListener("message", onMessage);
	window.addEventListener("naia:locale-change", onShellLocale);
	window.addEventListener("naia-config-changed", onShellLocale);
	window.addEventListener(INSTALLED_APP_RESPONSE_EVENT, onReply);
	window.addEventListener(INSTALLED_APP_SPEECH_RESULT_EVENT, onSpeechResult);
	if (isPaidApp) {
		window.addEventListener("naia-web-auth-changed", onAuthChanged);
		window.addEventListener("storage", onAuthStorage);
	}
	postLocale();
	return () => {
		frame.removeEventListener("load", onLoad);
		window.removeEventListener("message", onMessage);
		window.removeEventListener("naia:locale-change", onShellLocale);
		window.removeEventListener("naia-config-changed", onShellLocale);
		window.removeEventListener(INSTALLED_APP_RESPONSE_EVENT, onReply);
		window.removeEventListener(
			INSTALLED_APP_SPEECH_RESULT_EVENT,
			onSpeechResult,
		);
		if (isPaidApp) {
			window.removeEventListener("naia-web-auth-changed", onAuthChanged);
			window.removeEventListener("storage", onAuthStorage);
		}
		for (const requestId of pendingSpeech.keys())
			window.dispatchEvent(
				new CustomEvent(INSTALLED_APP_CANCEL_EVENT, { detail: { appId, requestId } }),
			);
		for (const timer of pendingSpeech.values()) clearTimeout(timer);
		for (const [requestId, timer] of pendingReplies) {
			clearTimeout(timer);
			window.dispatchEvent(new CustomEvent(INSTALLED_APP_ASK_ABORT_EVENT, { detail: { appId, requestId } }));
		}
		pendingSpeech.clear();
		pendingReplies.clear();
	};
}

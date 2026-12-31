import { bindHostedDisplay } from "../../lib/hosted-display";
import { installExtBridgeHost } from "./ext-bridge-host";
import { installInstalledAppContextBridge } from "./installed-app-context-bridge";
import { installInstalledAppHostBridge } from "./installed-app-host-bridge";
import { installRhwpHostBridge } from "./rhwp-host-bridge";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getLocale, t } from "../../lib/i18n";
import {
	appRegistry,
	resolveAppToolTargetOrigin,
	validateAppToolParameters,
} from "../../lib/app-registry";
import type { AppCenterProps, NaiaTool } from "../../lib/app-registry";
import {
	AppStoreHttpError,
	buildWebStoreUrl,
	getPlatformAppStoreAdapter,
} from "../../lib/app-store-adapter";
import { normalizeTauriAssetUrl } from "../../lib/asset-url";
import { sendAppSkills, sendAppSkillsClear } from "../../lib/chat-service";
import { NAIA_WEB_BASE_URL } from "../../lib/config";
import { Logger } from "../../lib/logger";
import { PAID_APP_FRAME_FILENAME } from "../../lib/paid-app-artifact";
import { installSlidesFilesBridge } from "../../lib/slides-files-bridge";
import { isTrustedSlidesEntry } from "../../lib/slides-host";
import { installSlidesHostBridge } from "../../lib/slides-host-bridge";
import { getWebBasePath, isWebMode, usesWebAgentCore } from "../../lib/web-runtime/web-assets";
import {
	getWebAuthenticatedUserId,
	WEB_REMOTE_KEY_STORAGE_KEY,
	WEB_REMOTE_USER_ID_STORAGE_KEY,
} from "../../lib/web-runtime/web-auth";
import { openWebLoginPrompt } from "../../lib/web-runtime/web-login-prompt";

/**
 * Tool-call protocol between the Shell and an installed iframe app.
 *
 * Shell → iframe:  { type: "naia-tool-call", id, tool, args }
 * iframe → Shell:  { type: "naia-tool-result", id, result? , error? }
 *
 * This is distinct from iframe-bridge.ts (`naia-bridge:*`), which carries
 * iframe → Shell service requests (readFile, secrets, …). Tool calls flow
 * host → app: the Agent invokes a app tool, the Shell routes it to the
 * app that owns it, the app computes the result in its own JS.
 */
const TOOL_CALL = "naia-tool-call";
const TOOL_RESULT = "naia-tool-result";
const TOOL_TIMEOUT_MS = 15_000;

/**
 * Linux(WebKitGTK)에서 `convertFileSrc` 는 `asset://localhost/…` 를 돌려주는데,
 * 셸 CSP `frame-src` 와 슬라이드 브리지(`slide-presenter-iframe-bridge.ts`)는
 * `http://asset.localhost` 만 허용한다 → 설치 앱 iframe 이 빈 화면으로 남는다
 * (2026-09-11 Linux 실측). AvatarCanvas 와 같은 정규화를 적용한다.
 */
export function installedAppFrameSrc(htmlEntry: string): string {
	if (isWebMode()) {
		return getPlatformAppStoreAdapter().resolveFrameSrc(htmlEntry);
	}
	return normalizeTauriAssetUrl(convertFileSrc(htmlEntry));
}

/**
 * Resolve `<iframe sandbox>` policy for installed mini-apps.
 *
 * Security boundary (Stage-1 Web App Store): any web mini-app or `/hosted-apps/*`
 * entry MUST omit `allow-same-origin` so the browser places the iframe into an
 * opaque `null` origin — physically blocking cookie, `localStorage`, and OPFS
 * access on `naia.land` / `dev.naia.land`.
 */
export function resolveInstalledAppSandboxAttr(
	frameSrc: string,
	trustedSlides: boolean,
): string {
	if (isWebMode() || /\/hosted-apps\//.test(frameSrc)) {
		return "allow-scripts allow-forms allow-downloads allow-popups";
	}
	return trustedSlides
		? "allow-scripts allow-same-origin allow-downloads allow-modals"
		: "allow-scripts allow-same-origin";
}

function generatePaidFrameNonce(): string {
	if (
		typeof globalThis.crypto?.randomUUID === "function"
	) {
		return globalThis.crypto.randomUUID();
	}
	const bytes = new Uint8Array(16);
	globalThis.crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type PaidLoadState =
	| { status: "loading" }
	| {
			status: "ready";
			html: string;
			version: string;
			permissions: readonly string[];
			tools: readonly NaiaTool[];
			generation: number;
			accountId?: string;
	  }
	| {
			status: "error";
			kind: "signIn" | "reauth" | "notOwned" | "failed";
	  };

function resolvePaidAppFrameSrc(): string {
	const origin =
		typeof window !== "undefined" ? window.location.origin : "http://localhost";
	return `${origin}${getWebBasePath()}${PAID_APP_FRAME_FILENAME}`;
}

export function createGenericInstalledApp(
	htmlEntry?: string,
	tools: NaiaTool[] = [],
	appId = "",
	permissions: string[] = [],
	options?: { paidArtifactOnly?: boolean },
) {
	const paidArtifactOnly = options?.paidArtifactOnly === true;

	return function GenericInstalledApp({ naia }: AppCenterProps) {
		const iframeRef = useRef<HTMLIFrameElement>(null);
		const paidGenerationRef = useRef(0);
		const pendingToolCallCleanupsRef = useRef<Set<() => void>>(new Set());
		const [paidState, setPaidState] = useState<PaidLoadState>({ status: "loading" });
		const [paidAttempt, setPaidAttempt] = useState(0);
		const [rhwpBridgeError, setRhwpBridgeError] = useState<string | null>(null);
		const effectivePermissions = paidArtifactOnly
			? paidState.status === "ready"
				? paidState.permissions
				: []
			: permissions;
		const effectiveTools = useMemo(
			() =>
				paidArtifactOnly
					? paidState.status === "ready"
						? [...paidState.tools]
						: []
					: tools,
			[paidArtifactOnly, paidState, tools],
		);
		const frameSrc = paidArtifactOnly
			? paidState.status === "ready"
				? resolvePaidAppFrameSrc()
				: ""
			: htmlEntry
				? installedAppFrameSrc(htmlEntry)
				: "";
		const trustedSlides = !paidArtifactOnly && htmlEntry ? isTrustedSlidesEntry(htmlEntry) : false;
		const sandboxAttr = paidArtifactOnly
			? "allow-scripts allow-forms allow-downloads allow-popups"
			: frameSrc
				? resolveInstalledAppSandboxAttr(frameSrc, trustedSlides)
				: "allow-scripts";
		const isOpaqueSandbox = !/\ballow-same-origin\b/i.test(sandboxAttr);

		useEffect(() => {
			if (!paidArtifactOnly) return;
			let active = true;
			const adapter = getPlatformAppStoreAdapter();
			setPaidState({ status: "loading" });
			if (typeof adapter.loadPaidAppArtifact !== "function") {
				setPaidState({ status: "error", kind: "failed" });
				return;
			}
			const startedAccountId = getWebAuthenticatedUserId();
			void adapter.loadPaidAppArtifact(appId).then(
				(loaded) => {
					if (!active) return;
					if (getWebAuthenticatedUserId() !== startedAccountId) {
						setPaidState({ status: "loading" });
						setPaidAttempt((n) => n + 1);
						return;
					}
					paidGenerationRef.current += 1;
					setPaidState({
						status: "ready",
						html: loaded.html,
						version: loaded.version,
						permissions: [...loaded.permissions],
						tools: [...(loaded.tools ?? [])],
						generation: paidGenerationRef.current,
						accountId: startedAccountId,
					});
				},
				(err: unknown) => {
					if (!active) return;
					Logger.warn("GenericInstalledApp", "Paid artifact verification failed", {
						appId,
						error: err instanceof Error ? err.message : String(err),
					});
					if (err instanceof AppStoreHttpError) {
						if (err.code === "auth_required") {
							setPaidState({ status: "error", kind: "signIn" });
							openWebLoginPrompt("app-store");
							return;
						}
						if (err.code === "unauthorized") {
							setPaidState({ status: "error", kind: "reauth" });
							openWebLoginPrompt("app-store", { reauthenticate: true });
							return;
						}
						if (err.code === "not_entitled") {
							setPaidState({ status: "error", kind: "notOwned" });
							return;
						}
					}
					setPaidState({ status: "error", kind: "failed" });
				},
			);
			const invalidateForAuthChange = () => {
				if (!active) return;
				// Immediately kill stale paid iframe on logout or account switch and re-verify.
				setPaidState({ status: "loading" });
				setPaidAttempt((n) => n + 1);
			};
			const onStorage = (event: StorageEvent) => {
				if (
					event.key === null ||
					event.key === WEB_REMOTE_KEY_STORAGE_KEY ||
					event.key === WEB_REMOTE_USER_ID_STORAGE_KEY
				) {
					invalidateForAuthChange();
				}
			};
			window.addEventListener("naia-web-auth-changed", invalidateForAuthChange);
			window.addEventListener("storage", onStorage);
			return () => {
				active = false;
				window.removeEventListener("naia-web-auth-changed", invalidateForAuthChange);
				window.removeEventListener("storage", onStorage);
			};
		}, [paidArtifactOnly, appId, paidAttempt]);

		useLayoutEffect(() => {
			if (
				!iframeRef.current ||
				!frameSrc ||
				(!htmlEntry && !paidArtifactOnly) ||
				(paidArtifactOnly && paidState.status !== "ready")
			) {
				return;
			}
			const frame = iframeRef.current;
			const disposeDisplay = usesWebAgentCore() ? bindHostedDisplay(frame, appId) : undefined;
			const disposeContextBridge = installInstalledAppContextBridge(frame, appId, htmlEntry);
			const disposeAppBridge = installInstalledAppHostBridge(
				frame,
				frameSrc,
				appId,
				effectivePermissions,
				paidArtifactOnly && paidState.status === "ready"
					? { accountId: paidState.accountId }
					: undefined,
			);
			const disposeExtBridge = installExtBridgeHost(
				frame,
				frameSrc,
				appId,
				effectivePermissions,
				paidArtifactOnly && paidState.status === "ready"
					? { accountId: paidState.accountId }
					: undefined,
			);
			const disposeFilesBridge = htmlEntry ? installSlidesFilesBridge(frame, htmlEntry) : undefined;
			const disposeHostBridge = htmlEntry
				? installSlidesHostBridge(frame, htmlEntry, {
						expectedFrameSrc: frameSrc,
					})
				: undefined;
			const disposeRhwpBridge = installRhwpHostBridge(frame, appId, {
				onError: (msg) => setRhwpBridgeError(msg),
			});
			return () => {
				disposeDisplay?.();
				disposeContextBridge();
				disposeAppBridge();
				disposeExtBridge();
				disposeHostBridge?.();
				disposeFilesBridge?.();
				disposeRhwpBridge();
			};
		}, [htmlEntry, paidArtifactOnly, paidState, frameSrc, appId, effectivePermissions]);

		useEffect(() => {
			if (!paidArtifactOnly || paidState.status !== "ready" || !iframeRef.current) return;
			const frame = iframeRef.current;
			const htmlToRender = paidState.html;
			const grantedPermissions = paidState.permissions;
			const nonce = generatePaidFrameNonce();
			let delivered = false;
			let disposed = false;
			let localeTimer: ReturnType<typeof setTimeout> | undefined;
			const ping = () => {
				if (delivered || disposed) return;
				frame.contentWindow?.postMessage({ type: "naia-paid-app:ping", nonce }, "*");
			};
			const onReady = (event: MessageEvent) => {
				if (delivered || disposed) return;
				const contentWindow = frame.contentWindow;
				if (!contentWindow || event.source !== contentWindow || event.origin !== "null") return;
				const data = event.data;
				if (
					!data ||
					typeof data !== "object" ||
					data.type !== "naia-paid-app:ready" ||
					data.nonce !== nonce
				) {
					return;
				}
				delivered = true;
				contentWindow.postMessage(
					{ type: "naia-paid-app:render", html: htmlToRender, nonce },
					"*",
				);
				if (grantedPermissions.includes("locale")) {
					localeTimer = setTimeout(() => {
						if (disposed || frame.contentWindow !== contentWindow) return;
						contentWindow.postMessage(
							{ type: "naia-app:locale", locale: getLocale() },
							"*",
						);
					}, 0);
				}
			};
			frame.addEventListener("load", ping);
			window.addEventListener("message", onReady);
			ping();
			return () => {
				disposed = true;
				if (localeTimer !== undefined) clearTimeout(localeTimer);
				frame.removeEventListener("load", ping);
				window.removeEventListener("message", onReady);
			};
		}, [paidArtifactOnly, paidState]);

		useEffect(() => {
			if (!paidArtifactOnly || !appId) return;
			if (paidState.status === "ready") {
				const verifiedTools = [...paidState.tools];
				appRegistry.setVerifiedPaidAppTools(appId, verifiedTools);
				void sendAppSkills(appId, verifiedTools);
				return () => {
					appRegistry.clearVerifiedPaidAppTools(appId);
					void sendAppSkillsClear(appId);
				};
			}
			appRegistry.clearVerifiedPaidAppTools(appId);
			void sendAppSkillsClear(appId);
		}, [paidArtifactOnly, appId, paidState]);

		// Clean up any in-flight tool call listeners/timers only when the app unmounts.
		useEffect(() => {
			const cleanups = pendingToolCallCleanupsRef.current;
			return () => {
				for (const cleanupPending of [...cleanups]) {
					cleanupPending();
				}
				cleanups.clear();
			};
		}, []);

		// Register a postMessage bridge for each declared tool.
		useEffect(() => {
			if (
				(!htmlEntry && !paidArtifactOnly) ||
				effectiveTools.length === 0 ||
				(paidArtifactOnly && paidState.status !== "ready")
			) {
				return;
			}

			const unsubs = effectiveTools.map((tool) =>
				naia.onToolCall(tool.name, async (args) => {
					const invalidArgs = validateAppToolParameters(tool, args);
					if (invalidArgs) throw new Error(invalidArgs);
					const iframe = iframeRef.current;
					const contentWindow = iframe?.contentWindow;
					if (!iframe || !contentWindow) {
						return "(app not loaded yet)";
					}
					const targetOrigin = isOpaqueSandbox
						? "*"
						: resolveAppToolTargetOrigin(iframe.src);
					if (!targetOrigin) {
						throw new Error("Cannot send app tool call: invalid target origin");
					}
					const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
					const target = contentWindow;
					return new Promise<string>((resolve, reject) => {
						let settled = false;
						const finish = (outcome: { ok: true; value: string } | { ok: false; error: unknown }) => {
							if (settled) return;
							settled = true;
							window.removeEventListener("message", onResult);
							clearTimeout(timer);
							pendingToolCallCleanupsRef.current.delete(cancelOnUnmount);
							if (outcome.ok) {
								resolve(outcome.value);
							} else {
								reject(outcome.error);
							}
						};
						const cancelOnUnmount = () => {
							finish({ ok: true, value: `(app unmounted during tool call: ${tool.name})` });
						};
						const onResult = (e: MessageEvent) => {
							const d = e.data;
							if (
								e.source !== target ||
								(isOpaqueSandbox && e.origin !== "null") ||
								!d ||
								typeof d !== "object" ||
								d.type !== TOOL_RESULT ||
								d.id !== id
							) {
								return;
							}
							if (d.error) {
								finish({ ok: true, value: String(d.error) });
								return;
							}
							const r = d.result;
							finish({
								ok: true,
								value:
									typeof r === "string"
										? r
										: r == null
											? "ok"
											: JSON.stringify(r),
							});
						};
						const timer = setTimeout(() => {
							Logger.warn("GenericInstalledApp", "App tool call timed out", {
								appId,
								tool: tool.name,
								timeoutMs: TOOL_TIMEOUT_MS,
							});
							finish({
								ok: true,
								value: `(app tool timeout after ${TOOL_TIMEOUT_MS}ms: ${tool.name})`,
							});
						}, TOOL_TIMEOUT_MS);
						pendingToolCallCleanupsRef.current.add(cancelOnUnmount);
						window.addEventListener("message", onResult);
						try {
							contentWindow.postMessage(
								{ type: TOOL_CALL, id, tool: tool.name, args },
								targetOrigin,
							);
						} catch (err) {
							finish({ ok: false, error: err });
						}
					});
				}),
			);

			return () => {
				for (const u of unsubs) u();
			};
		}, [appId, naia, htmlEntry, paidArtifactOnly, paidState, effectiveTools, isOpaqueSandbox]);

		if (paidArtifactOnly) {
			if (paidState.status === "ready") {
				return (
					<iframe
						key={paidState.generation}
						ref={iframeRef}
						className="generic-installed-app__iframe"
						src={frameSrc}
						title="App"
						allow={
							effectivePermissions.includes("clipboard.write")
								? "clipboard-write"
								: undefined
						}
						sandbox={sandboxAttr}
						allowFullScreen={usesWebAgentCore()}
					/>
				);
			}
			if (paidState.status === "loading") {
				return (
					<div className="generic-installed-app" role="status" data-testid="paid-app-loading">
						<p className="generic-installed-app__msg">{t("webAppInstall.checking")}</p>
					</div>
				);
			}
			const locale = getLocale();
			const shopUrl = buildWebStoreUrl(`${NAIA_WEB_BASE_URL.replace(/\/$/u, "")}/${locale}/apps`);
			const errorKey =
				paidState.kind === "signIn" || paidState.kind === "reauth"
					? "webAppInstall.signIn"
					: paidState.kind === "notOwned"
						? "webAppInstall.notOwned"
						: "webAppInstall.failed";
			return (
				<div className="generic-installed-app" role="alert" data-testid="paid-app-error">
					<p className="generic-installed-app__msg">{t(errorKey)}</p>
					<div className="sync-dialog-actions">
						{(paidState.kind === "signIn" || paidState.kind === "reauth") && (
							<button
								type="button"
								data-track-id="web.paid-app.sign-in"
								className="app-install-confirm-btn"
								onClick={() =>
									openWebLoginPrompt("app-store", {
										reauthenticate: paidState.kind === "reauth",
									})
								}
							>
								{t("webAppInstall.signIn")}
							</button>
						)}
						{paidState.kind === "notOwned" && (
							<a
								href={shopUrl}
								data-testid="paid-app-shop"
								data-track-id="web.paid-app.shop"
							>
								{t("webAppInstall.shop")}
							</a>
						)}
						<button
							type="button"
							data-track-id="web.paid-app.retry"
							className="app-install-cancel-btn"
							onClick={() => setPaidAttempt((n) => n + 1)}
						>
							{t("common.retry")}
						</button>
					</div>
				</div>
			);
		}

		if (htmlEntry) {
			return (
				<>
					{rhwpBridgeError && (
						<div
							role="alert"
							data-testid="rhwp-bridge-error"
							style={{
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: 8,
								padding: "8px 12px",
								background: "rgba(220, 38, 38, 0.14)",
								color: "var(--text-primary, #f8fafc)",
								fontSize: 13,
								borderBottom: "1px solid rgba(220, 38, 38, 0.35)",
							}}
						>
							<span>{rhwpBridgeError}</span>
							<button
								type="button"
								data-track-id="web.rhwp-bridge.dismiss-error"
								data-testid="rhwp-bridge-error-dismiss"
								aria-label={t("webExplorer.close")}
								onClick={() => setRhwpBridgeError(null)}
								style={{
									background: "transparent",
									border: "none",
									color: "inherit",
									cursor: "pointer",
									fontSize: 14,
									padding: "2px 6px",
								}}
							>
								✕
							</button>
						</div>
					)}
					<iframe
						ref={iframeRef}
						className="generic-installed-app__iframe"
						src={frameSrc}
						title="App"
						allow={permissions.includes("clipboard.write") ? "clipboard-write" : undefined}
						sandbox={sandboxAttr}
						allowFullScreen={trustedSlides || usesWebAgentCore()}
					/>
				</>
			);
		}

		return (
			<div className="generic-installed-app">
				<div className="generic-installed-app__icon">📦</div>
				<p className="generic-installed-app__msg">
					{t("g1b.genericNotLoaded")}
				</p>
				<p className="generic-installed-app__hint">
					{t("g1b.genericAddIndex")}
				</p>
			</div>
		);
	};
}

/** Static placeholder — used before htmlEntry is known (e.g. import-time fallback). */
export function GenericInstalledApp(_props: AppCenterProps) {
	return createGenericInstalledApp()(_props);
}

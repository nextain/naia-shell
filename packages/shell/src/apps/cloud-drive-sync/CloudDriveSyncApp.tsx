import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NaiaContextBridge } from "../../lib/app-registry";
import { type WebFs, getOpfsWebFs } from "../../lib/web-runtime/web-fs";
import { getWebAuthenticatedUserId } from "../../lib/web-runtime/web-auth";
import { setBrowserCloudSyncMode } from "./CloudSyncModePrompt";
import {
	applyRemoteBindingToLocal,
	deleteCloudDriveBinding,
	fetchCloudDriveBinding,
	saveCloudDriveBinding,
} from "./cloud-drive-binding";
import { createGoogleDriveAdapter } from "./google-drive-adapter";
import {
	buildAuthorizeUrl,
	clearTokens,
	exchangeAuthorizationCode,
	generateCodeChallenge,
	generateCodeVerifier,
	loadTokens,
	saveTokens,
} from "./oauth-pkce";
import { createOneDriveAdapter } from "./onedrive-adapter";
import {
	DEFAULT_SYNC_ROOTS,
	SELECTABLE_SYNC_ROOTS,
	executeSync,
	loadSyncBaseline,
	planSync,
	scanLocalFiles,
} from "./sync-engine";
import type {
	CloudDriveAdapter,
	CloudDriveProviderId,
	InitialSyncStrategy,
	SyncConflict,
	SyncDirection,
	SyncLogEntry,
	SyncPlan,
	SyncProgress,
	SyncResult,
} from "./types";
import "./cloud-drive-sync.css";

export interface CloudDriveSyncAppProps {
	naia?: NaiaContextBridge;
	bridge?: NaiaContextBridge;
	webFs?: WebFs;
	adapterFactory?: (
		provider: CloudDriveProviderId,
		accessToken: string,
		remoteFolder?: string,
	) => CloudDriveAdapter;
	initialAccessToken?: string;
	defaultClientIds?: Partial<Record<CloudDriveProviderId, string>>;
}

const OAUTH_PENDING_STORAGE_KEY = "naia.cloud-drive-sync.oauth.pending";
const OAUTH_CALLBACK_MESSAGE_TYPE = "naia-cloud-drive-oauth-callback";
const OAUTH_BROADCAST_CHANNEL = "naia-cloud-drive-oauth";

interface PendingOAuthState {
	provider: CloudDriveProviderId;
	state: string;
	verifier: string;
	clientId: string;
	redirectUri: string;
}

const REMOTE_FOLDER_STORAGE_KEY = "naia-cloud-drive-remote-folders";
const DEFAULT_REMOTE_FOLDERS: Record<CloudDriveProviderId, string> = {
	"google-drive": "Naia ADK Sync",
	onedrive: "NaiaADK",
};

function sanitizeRemoteFolderPath(
	raw: string,
	fallback: string,
): string {
	const cleaned = raw
		.replace(/\\/g, "/")
		.split("/")
		.map((seg) => seg.trim())
		.filter((seg) => seg.length > 0 && seg !== "." && seg !== "..")
		.join("/");
	return cleaned || fallback;
}

function loadSavedRemoteFolders(): Record<CloudDriveProviderId, string> {
	const defaults = { ...DEFAULT_REMOTE_FOLDERS };
	try {
		if (typeof localStorage === "undefined") return defaults;
		const raw = localStorage.getItem(REMOTE_FOLDER_STORAGE_KEY);
		if (!raw) return defaults;
		const parsed = JSON.parse(raw) as Partial<
			Record<CloudDriveProviderId, unknown>
		>;
		return {
			"google-drive":
				typeof parsed["google-drive"] === "string" &&
				parsed["google-drive"].trim().length > 0
					? parsed["google-drive"].trim()
					: defaults["google-drive"],
			onedrive:
				typeof parsed.onedrive === "string" && parsed.onedrive.trim().length > 0
					? parsed.onedrive.trim()
					: defaults.onedrive,
		};
	} catch {
		return defaults;
	}
}

const DEFAULT_ROOT_DIRS: readonly string[] = DEFAULT_SYNC_ROOTS;
const SELECTABLE_ROOT_DIRS: readonly string[] = SELECTABLE_SYNC_ROOTS;
const SUPPORTED_MANUAL_LOCALES = new Set([
	"ko",
	"en",
	"ja",
	"zh",
	"es",
	"fr",
	"de",
	"pt",
	"ru",
	"ar",
	"hi",
	"id",
	"vi",
	"bn",
]);

function resolveManualLocale(): string {
	const docLang =
		typeof document !== "undefined"
			? document.documentElement?.lang?.trim()
			: "";
	const navLang =
		typeof navigator !== "undefined" ? navigator.language?.trim() : "";
	const raw = docLang || navLang;
	if (!raw) return "ko";
	const primary = raw.split(/[-_]/)[0]?.toLowerCase() ?? "";
	if (!primary) return "ko";
	return SUPPORTED_MANUAL_LOCALES.has(primary) ? primary : "en";
}

function formatRootLabel(dir: string): string {
	if (dir === "memory-personal.json") return dir;
	if (dir === "naia-settings") {
		return "naia-settings/ (개인 설정 · 민감 키 제외)";
	}
	return `${dir}/`;
}

function getEnvClientId(provider: CloudDriveProviderId): string {
	const env = (import.meta as { env?: Record<string, string | undefined> }).env;
	if (provider === "google-drive") {
		return (
			env?.VITE_NAIA_GOOGLE_OAUTH_CLIENT_ID ??
			env?.VITE_GOOGLE_DRIVE_CLIENT_ID ??
			""
		);
	}
	return (
		env?.VITE_NAIA_ONEDRIVE_OAUTH_CLIENT_ID ??
		env?.VITE_ONEDRIVE_CLIENT_ID ??
		""
	);
}

export function CloudDriveSyncApp({
	naia,
	bridge,
	webFs,
	adapterFactory,
	initialAccessToken,
	defaultClientIds,
}: CloudDriveSyncAppProps) {
	const activeBridge = naia ?? bridge;
	const resolvedDefaultClientIds = useMemo<Record<CloudDriveProviderId, string>>(
		() => ({
			"google-drive":
				defaultClientIds?.["google-drive"] ?? getEnvClientId("google-drive"),
			onedrive: defaultClientIds?.onedrive ?? getEnvClientId("onedrive"),
		}),
		[defaultClientIds],
	);
	const [provider, setProvider] = useState<CloudDriveProviderId>("google-drive");
	const [showGuide, setShowGuide] = useState(false);
	const [clientIds, setClientIds] = useState<Record<CloudDriveProviderId, string>>(
		() => ({ ...resolvedDefaultClientIds }),
	);
	const [tokens, setTokens] = useState<Record<CloudDriveProviderId, string>>({
		"google-drive":
			initialAccessToken ?? loadTokens("google-drive")?.accessToken ?? "",
		onedrive: initialAccessToken ?? loadTokens("onedrive")?.accessToken ?? "",
	});
	const [remoteFolders, setRemoteFolders] = useState<
		Record<CloudDriveProviderId, string>
	>(() => loadSavedRemoteFolders());
	const [selectedRoots, setSelectedRoots] = useState<string[]>([
		...DEFAULT_ROOT_DIRS,
	]);
	const [direction, setDirection] = useState<SyncDirection>("bidirectional");
	const [initialSyncStrategy, setInitialSyncStrategy] =
		useState<InitialSyncStrategy>("cloud-canonical");
	const [propagateDeletes, setPropagateDeletes] = useState(false);
	const [plan, setPlan] = useState<SyncPlan | null>(null);
	const [progress, setProgress] = useState<SyncProgress | null>(null);
	const [lastResult, setLastResult] = useState<SyncResult | null>(null);
	const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
	const [logs, setLogs] = useState<SyncLogEntry[]>([]);
	const [busy, setBusy] = useState(false);
	const [statusMessage, setStatusMessage] = useState<string>("");
	const [pendingOverwritePaths, setPendingOverwritePaths] = useState<
		string[] | null
	>(null);
	const abortRef = useRef<AbortController | null>(null);
	const pendingOAuthRef = useRef<PendingOAuthState | null>(null);

	const appendLog = useCallback(
		(level: SyncLogEntry["level"], message: string, path?: string) => {
			setLogs((prev) => [
				{
					id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
					timestamp: new Date().toISOString(),
					level,
					message,
					path,
				},
				...prev.slice(0, 49),
			]);
		},
		[],
	);

	const currentToken = tokens[provider];
	const currentClientId = clientIds[provider];
	const currentRemoteFolder = remoteFolders[provider];
	const hasDefaultClientId = resolvedDefaultClientIds[provider].trim().length > 0;
	const isConnected = currentToken.trim().length > 0;
	const manualHref = `/${resolveManualLocale()}/manual/cloud-drive-sync`;

	const handleRemoteFolderChange = useCallback(
		(nextVal: string) => {
			setRemoteFolders((prev) => {
				const updated = { ...prev, [provider]: nextVal };
				try {
					if (typeof localStorage !== "undefined") {
						localStorage.setItem(
							REMOTE_FOLDER_STORAGE_KEY,
							JSON.stringify(updated),
						);
					}
				} catch {
					// ignore storage failure
				}
				return updated;
			});
		},
		[provider],
	);

	const resolveAdapter = useCallback(
		(targetProvider: CloudDriveProviderId): CloudDriveAdapter => {
			const token = tokens[targetProvider];
			if (!token) {
				throw new Error(`Not connected to ${targetProvider}`);
			}
			const safeFolder = sanitizeRemoteFolderPath(
				remoteFolders[targetProvider] ?? "",
				DEFAULT_REMOTE_FOLDERS[targetProvider],
			);
			if (adapterFactory) {
				return adapterFactory(targetProvider, token, safeFolder);
			}
			if (targetProvider === "google-drive") {
				return createGoogleDriveAdapter({
					getAccessToken: () => token,
					rootFolderName: safeFolder,
				});
			}
			return createOneDriveAdapter({
				getAccessToken: () => token,
				rootSubfolder: safeFolder,
			});
		},
		[adapterFactory, remoteFolders, tokens],
	);

	const handleConnectOAuth = useCallback(async () => {
		if (!currentClientId.trim()) {
			setStatusMessage("Client ID를 먼저 입력해 주세요.");
			return;
		}
		try {
			const verifier = generateCodeVerifier();
			const challenge = await generateCodeChallenge(verifier);
			const state = generateCodeVerifier(43);
			const redirectUri =
				typeof window !== "undefined"
					? `${window.location.origin}/oauth/callback`
					: "https://localhost/oauth/callback";
			const pending: PendingOAuthState = {
				provider,
				state,
				verifier,
				clientId: currentClientId.trim(),
				redirectUri,
			};
			pendingOAuthRef.current = pending;
			try {
				if (typeof sessionStorage !== "undefined") {
					sessionStorage.setItem(
						OAUTH_PENDING_STORAGE_KEY,
						JSON.stringify(pending),
					);
				}
			} catch {
				// ignore sessionStorage failure
			}
			const authUrl = buildAuthorizeUrl({
				provider,
				clientId: pending.clientId,
				redirectUri,
				codeChallenge: challenge,
				state,
				scope:
					provider === "onedrive"
						? "Files.ReadWrite offline_access"
						: undefined,
			});
			appendLog("info", `OAuth PKCE 인증 URL 생성 완료 (${provider})`);
			setStatusMessage("브라우저 인증 창을 열어 연결을 진행하세요.");
			if (typeof window !== "undefined" && typeof window.open === "function") {
				window.open(
					authUrl,
					"naia-cloud-drive-oauth",
					"width=540,height=680",
				);
			}
		} catch (err) {
			appendLog(
				"error",
				`OAuth 시작 실패: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}, [appendLog, currentClientId, provider]);

	useEffect(() => {
		if (typeof window === "undefined") return;

		const readPending = (): PendingOAuthState | null => {
			if (pendingOAuthRef.current) return pendingOAuthRef.current;
			try {
				const raw = sessionStorage.getItem(OAUTH_PENDING_STORAGE_KEY);
				if (!raw) return null;
				return JSON.parse(raw) as PendingOAuthState;
			} catch {
				return null;
			}
		};

		const clearPending = () => {
			pendingOAuthRef.current = null;
			try {
				sessionStorage.removeItem(OAUTH_PENDING_STORAGE_KEY);
			} catch {
				// ignore
			}
		};

		const handleCallbackPayload = async (payload: unknown) => {
			if (!payload || typeof payload !== "object") return;
			const msg = payload as {
				type?: unknown;
				code?: unknown;
				state?: unknown;
				error?: unknown;
				errorDescription?: unknown;
			};
			if (msg.type !== OAUTH_CALLBACK_MESSAGE_TYPE) return;

			const pending = readPending();
			if (!pending) return;

			const returnedState = typeof msg.state === "string" ? msg.state.trim() : "";
			if (!returnedState || returnedState !== pending.state) {
				appendLog("error", "OAuth 상태(state) 불일치로 콜백이 거부되었습니다.");
				setStatusMessage("OAuth 인증 상태가 일치하지 않습니다. 다시 시도해 주세요.");
				clearPending();
				return;
			}

			if (typeof msg.error === "string" && msg.error.trim()) {
				const desc =
					typeof msg.errorDescription === "string" && msg.errorDescription.trim()
						? `${msg.error}: ${msg.errorDescription}`
						: msg.error;
				appendLog("error", `OAuth 인증 거부: ${desc}`);
				setStatusMessage(`OAuth 연결 취소/오류: ${desc}`);
				clearPending();
				return;
			}

			const code = typeof msg.code === "string" ? msg.code.trim() : "";
			if (!code) return;

			clearPending();
			setBusy(true);
			setStatusMessage("OAuth 토큰을 교환하는 중입니다...");
			try {
				const tokenSet = await exchangeAuthorizationCode({
					provider: pending.provider,
					clientId: pending.clientId,
					code,
					codeVerifier: pending.verifier,
					redirectUri: pending.redirectUri,
				});
				saveTokens(pending.provider, tokenSet);
				const authUserId = getWebAuthenticatedUserId();
				if (authUserId) {
					setBrowserCloudSyncMode(authUserId, "cloud");
				}
				const safeFolder = sanitizeRemoteFolderPath(
					loadSavedRemoteFolders()[pending.provider] ?? "",
					DEFAULT_REMOTE_FOLDERS[pending.provider],
				);
				void saveCloudDriveBinding({
					provider: pending.provider,
					remoteFolder: safeFolder,
					refresh_token: tokenSet.refreshToken,
					access_token: tokenSet.accessToken,
					expires_at: tokenSet.expiresAt,
				});
				setTokens((prev) => ({
					...prev,
					[pending.provider]: tokenSet.accessToken,
				}));
				setProvider(pending.provider);
				setStatusMessage("OAuth 연결이 완료되었습니다.");
				appendLog("info", `OAuth PKCE 연결 완료 (${pending.provider})`);
			} catch (err) {
				const errMsg = err instanceof Error ? err.message : String(err);
				setStatusMessage(`OAuth 토큰 교환 실패: ${errMsg}`);
				appendLog("error", `OAuth 토큰 교환 실패: ${errMsg}`);
			} finally {
				setBusy(false);
			}
		};

		const onMessage = (ev: MessageEvent) => {
			if (ev.origin !== window.location.origin) return;
			void handleCallbackPayload(ev.data);
		};
		window.addEventListener("message", onMessage);

		let channel: BroadcastChannel | null = null;
		if (typeof BroadcastChannel !== "undefined") {
			try {
				channel = new BroadcastChannel(OAUTH_BROADCAST_CHANNEL);
				channel.onmessage = (ev) => {
					void handleCallbackPayload(ev.data);
				};
			} catch {
				channel = null;
			}
		}

		return () => {
			window.removeEventListener("message", onMessage);
			try {
				channel?.close();
			} catch {
				// ignore
			}
		};
	}, [appendLog]);

	const handleDisconnect = useCallback(() => {
		clearTokens(provider);
		setTokens((prev) => ({ ...prev, [provider]: "" }));
		setPlan(null);
		void deleteCloudDriveBinding();
		setStatusMessage("연결이 해제되었습니다 (계정 연동 해제 포함).");
		appendLog("info", `연결 해제 (${provider})`);
	}, [appendLog, provider]);

	useEffect(() => {
		if (initialAccessToken) return;
		if (loadTokens("google-drive") || loadTokens("onedrive")) return;
		let alive = true;
		void fetchCloudDriveBinding().then((res) => {
			if (!alive || !res || !res.bound) return;
			applyRemoteBindingToLocal(res);
			setProvider(res.provider);
			setRemoteFolders((prev) => ({
				...prev,
				[res.provider]: res.remoteFolder,
			}));
			setTokens((prev) => ({
				...prev,
				[res.provider]: res.access_token,
			}));
			setStatusMessage(
				`계정에 연결된 ${res.provider === "onedrive" ? "OneDrive" : "Google Drive"} (${res.remoteFolder}) 설정을 자동으로 불러왔습니다.`,
			);
			appendLog(
				"info",
				`계정 클라우드 바인딩 자동 복원 (${res.provider}: ${res.remoteFolder})`,
			);
		});
		return () => {
			alive = false;
		};
	}, [appendLog, initialAccessToken]);

	const runPreview = useCallback(
		async (targetProvider: CloudDriveProviderId = provider): Promise<SyncPlan> => {
			setBusy(true);
			setStatusMessage("변경 사항을 분석 중입니다...");
			try {
				const fs = webFs ?? getOpfsWebFs();
				const safeFolder = sanitizeRemoteFolderPath(
					remoteFolders[targetProvider] ?? "",
					DEFAULT_REMOTE_FOLDERS[targetProvider],
				);
				const adapter = resolveAdapter(targetProvider);
				const [scanRes, remoteFiles, baseline] = await Promise.all([
					scanLocalFiles(fs, selectedRoots),
					adapter.listFiles(),
					loadSyncBaseline(fs, targetProvider),
				]);
				const computed = planSync({
					provider: targetProvider,
					direction,
					localFiles: scanRes.files,
					remoteFiles,
					baseline,
					rootDirs: selectedRoots,
					propagateDeletes,
					initialSyncStrategy,
					remoteFolder: safeFolder,
				});
				setPlan(computed);
				setStatusMessage(
					`미리보기 완료: 올리기 ${computed.counts.upload} / 내려받기 ${computed.counts.download} / 충돌 ${computed.counts.conflict}`,
				);
				appendLog(
					"info",
					`Dry-Run 완료 (${targetProvider}): +${computed.counts.upload} / -${computed.counts.download} / !${computed.counts.conflict}`,
				);
				return computed;
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				setStatusMessage(`미리보기 오류: ${msg}`);
				appendLog("error", `Dry-Run 오류: ${msg}`);
				throw err;
			} finally {
				setBusy(false);
			}
		},
		[
			appendLog,
			direction,
			initialSyncStrategy,
			propagateDeletes,
			provider,
			remoteFolders,
			resolveAdapter,
			selectedRoots,
			webFs,
		],
	);

	const runSync = useCallback(
		async (
			targetProvider: CloudDriveProviderId = provider,
			options?: { confirmedOverwrite?: boolean },
		): Promise<SyncResult | null> => {
			const controller = new AbortController();
			abortRef.current = controller;
			setBusy(true);
			setStatusMessage("동기화를 진행 중입니다...");
			try {
				const fs = webFs ?? getOpfsWebFs();
				const safeFolder = sanitizeRemoteFolderPath(
					remoteFolders[targetProvider] ?? "",
					DEFAULT_REMOTE_FOLDERS[targetProvider],
				);
				const adapter = resolveAdapter(targetProvider);

				if (!options?.confirmedOverwrite) {
					const [scanRes, remoteFiles, baseline] = await Promise.all([
						scanLocalFiles(fs, selectedRoots, controller.signal),
						adapter.listFiles(controller.signal),
						loadSyncBaseline(fs, targetProvider),
					]);
					const prePlan = planSync({
						provider: targetProvider,
						direction,
						localFiles: scanRes.files,
						remoteFiles,
						baseline,
						rootDirs: selectedRoots,
						propagateDeletes,
						initialSyncStrategy,
						remoteFolder: safeFolder,
					});
					const atRiskPaths = prePlan.items
						.filter(
							(item) =>
								(item.action === "download" && Boolean(item.local)) ||
								item.action === "delete-local",
						)
						.map((item) => item.path);
					if (atRiskPaths.length > 0) {
						setPlan(prePlan);
						setPendingOverwritePaths(atRiskPaths);
						setStatusMessage(
							`경고: 로컬 OPFS 파일 ${atRiskPaths.length}건이 클라우드 내용으로 덮어쓰기(또는 삭제)됩니다. 확인 후 진행해 주세요.`,
						);
						appendLog(
							"warn",
							`OPFS 덮어쓰기 경고 (${atRiskPaths.length}건): 사용자 확인 대기`,
						);
						return null;
					}
				}

				setPendingOverwritePaths(null);
				const res = await executeSync({
					adapter,
					webFs: fs,
					direction,
					rootDirs: selectedRoots,
					propagateDeletes,
					initialSyncStrategy,
					remoteFolder: safeFolder,
					signal: controller.signal,
					onProgress: (p) => setProgress(p),
				});
				setLastResult(res);
				if (!res.aborted) {
					const activeToken = tokens[targetProvider];
					if (activeToken) {
						void saveCloudDriveBinding({
							provider: targetProvider,
							remoteFolder: safeFolder,
							access_token: activeToken,
						});
					}
				}
				if (res.conflicts.length > 0) {
					setConflicts((prev) => [...res.conflicts, ...prev]);
				}
				const summary = res.aborted
					? "동기화가 취소되었습니다."
					: `동기화 완료: 올리기 ${res.uploaded}, 내려받기 ${res.downloaded}, 충돌 ${res.conflicts.length}`;
				setStatusMessage(summary);
				appendLog(res.errors.length > 0 ? "warn" : "info", summary);
				return res;
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				setStatusMessage(`동기화 오류: ${msg}`);
				appendLog("error", `동기화 오류: ${msg}`);
				throw err;
			} finally {
				abortRef.current = null;
				setBusy(false);
			}
		},
		[
			appendLog,
			direction,
			initialSyncStrategy,
			propagateDeletes,
			provider,
			remoteFolders,
			resolveAdapter,
			selectedRoots,
			webFs,
		],
	);

	const handleCancel = useCallback(() => {
		abortRef.current?.abort();
	}, []);

	const toggleRoot = useCallback((dir: string) => {
		if (!SELECTABLE_ROOT_DIRS.includes(dir)) return;
		setSelectedRoots((prev) =>
			prev.includes(dir) ? prev.filter((d) => d !== dir) : [...prev, dir],
		);
	}, []);

	const handleTokenChange = useCallback(
		(val: string) => {
			setTokens((prev) => ({ ...prev, [provider]: val }));
			if (val.trim()) {
				saveTokens(provider, {
					accessToken: val.trim(),
					expiresAt: Date.now() + 3600_000,
					tokenType: "Bearer",
				});
			}
		},
		[provider],
	);

	useEffect(() => {
		if (!activeBridge) return;
		const unsub = activeBridge.onToolCall("skill_cloud_drive_sync", async (args) => {
			const action = String(args.action ?? "status");
			if (action === "status") {
				return JSON.stringify({
					provider,
					connected: isConnected,
					direction,
					rootDirs: selectedRoots,
					lastResult,
					conflictCount: conflicts.length,
				});
			}
			if (action === "list_conflicts") {
				return JSON.stringify({ conflicts });
			}
			if (action === "preview") {
				const p = await runPreview(provider);
				return JSON.stringify({
					counts: p.counts,
					massDeleteBlocked: p.massDeleteBlocked,
					itemCount: p.items.length,
				});
			}
			if (action === "sync") {
				const r = await runSync(provider, { confirmedOverwrite: true });
				return JSON.stringify(r);
			}
			return JSON.stringify({ error: `Unsupported action: ${action}` });
		});
		return unsub;
	}, [
		activeBridge,
		conflicts,
		direction,
		isConnected,
		lastResult,
		provider,
		runPreview,
		runSync,
		selectedRoots,
	]);

	const actionableItems = useMemo(
		() => (plan ? plan.items.filter((i) => i.action !== "noop") : []),
		[plan],
	);

	const clientIdField = (
		<label className="cds-label">
			OAuth Client ID
			<input
				type="text"
				className="cds-input"
				value={currentClientId}
				onChange={(e) =>
					setClientIds((prev) => ({ ...prev, [provider]: e.target.value }))
				}
				placeholder={
					provider === "google-drive"
						? "Google OAuth Client ID"
						: "Microsoft Entra Client ID"
				}
			/>
		</label>
	);

	const oauthActionRow = (
		<div className="cds-row">
			<button
				type="button"
				className="cds-btn"
				onClick={handleConnectOAuth}
				disabled={busy}
			>
				OAuth 연결
			</button>
			{isConnected && (
				<button
					type="button"
					className="cds-btn secondary"
					onClick={handleDisconnect}
					disabled={busy}
				>
					연결 해제
				</button>
			)}
		</div>
	);

	return (
		<div className="cds-root" data-testid="cloud-drive-sync-app">
			<header className="cds-header">
				<h2>클라우드 드라이브 동기화</h2>
				<div className="cds-header-actions">
					<button
						type="button"
						className="cds-btn secondary cds-header-btn"
						data-testid="cds-guide-toggle"
						aria-expanded={showGuide}
						onClick={() => setShowGuide((prev) => !prev)}
					>
						사용 안내
					</button>
					<a
						className="cds-btn secondary cds-header-btn cds-manual-link"
						data-testid="cds-manual-link"
						href={manualHref}
						target="_blank"
						rel="noopener noreferrer"
					>
						상세 매뉴얼
					</a>
					<span className={`cds-badge ${isConnected ? "connected" : ""}`}>
						{isConnected ? "연결됨" : "미연결"}
					</span>
				</div>
			</header>

			{showGuide && (
				<section
					className="cds-section cds-guide-panel"
					data-testid="cds-guide-panel"
					aria-label="클라우드 드라이브 동기화 사용 안내"
				>
					<div className="cds-subtitle">빠른 시작 안내</div>
					<ol className="cds-guide-steps">
						<li>Google Drive / OneDrive 제공자 선택</li>
						<li>OAuth 연결 (또는 액세스 토큰 입력)</li>
						<li>동기화 대상 프로필·폴더 선택</li>
						<li>Dry-Run(미리보기) 확인 후 동기화 실행</li>
					</ol>
				</section>
			)}

			<div className="cds-tabs" role="tablist" aria-label="클라우드 프로바이더">
				<button
					type="button"
					role="tab"
					aria-selected={provider === "google-drive"}
					className={`cds-tab ${provider === "google-drive" ? "active" : ""}`}
					onClick={() => setProvider("google-drive")}
				>
					Google Drive
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={provider === "onedrive"}
					className={`cds-tab ${provider === "onedrive" ? "active" : ""}`}
					onClick={() => setProvider("onedrive")}
				>
					OneDrive
				</button>
			</div>

			<section className="cds-section">
				{hasDefaultClientId ? (
					<>
						{oauthActionRow}
						<label className="cds-label">
							Access Token (직접 입력 또는 OAuth PKCE)
							<input
								type="password"
								className="cds-input"
								value={currentToken}
								onChange={(e) => handleTokenChange(e.target.value)}
								placeholder="브라우저 메모리 전용 토큰"
							/>
						</label>
						<details className="cds-advanced" data-testid="cds-oauth-advanced">
							<summary>고급 설정 (Client ID 직접 입력)</summary>
							<div className="cds-advanced-body">{clientIdField}</div>
						</details>
					</>
				) : (
					<>
						<div className="cds-hint" data-testid="cds-oauth-missing-hint">
							기본 OAuth Client ID가 설정되어 있지 않습니다.{" "}
							{provider === "google-drive"
								? "Google Cloud Console"
								: "Microsoft Entra ID"}
							에서 발급한 Client ID를 입력하거나 아래에 Access Token을 직접 입력해
							연결하세요.
						</div>
						{clientIdField}
						<label className="cds-label">
							Access Token (직접 입력 또는 OAuth PKCE)
							<input
								type="password"
								className="cds-input"
								value={currentToken}
								onChange={(e) => handleTokenChange(e.target.value)}
								placeholder="브라우저 메모리 전용 토큰"
							/>
						</label>
						{oauthActionRow}
					</>
				)}
			</section>

			<section className="cds-section">
				<div className="cds-subtitle">클라우드 저장 폴더 (정본 경로)</div>
				<label className="cds-label">
					{provider === "onedrive"
						? "OneDrive 동기화 폴더 경로"
						: "Google Drive 동기화 폴더 경로"}
					<input
						type="text"
						className="cds-input"
						data-testid="cds-remote-folder-input"
						value={currentRemoteFolder}
						onChange={(e) => handleRemoteFolderChange(e.target.value)}
						placeholder={
							provider === "onedrive"
								? "예: NaiaADK 또는 Documents/NaiaADK"
								: "예: Naia ADK Sync 또는 Naia/luke-adk"
						}
						disabled={busy}
					/>
				</label>
				<div className="cds-hint" data-testid="cds-remote-folder-hint">
					지정한 {provider === "onedrive" ? "OneDrive" : "Google Drive"} 폴더가
					ADK 정본 위치가 됩니다. 새 폴더를 지정하면 현재 OPFS로 초기화되고,
					이미 ADK 파일이 있는 폴더를 지정하면 클라우드를 정본으로 OPFS에
					반영합니다.
				</div>

				<div className="cds-subtitle">초기 연결 기준 (기존 ADK 폴더 감지 시)</div>
				<div
					className="cds-stack"
					role="radiogroup"
					aria-label="초기 연결 기준"
				>
					{(
						[
							[
								"cloud-canonical",
								"클라우드 정본 우선 (권장 · 기존 ADK 폴더가 있으면 클라우드 내용으로 OPFS 덮어쓰기)",
							],
							[
								"local-canonical",
								"로컬 OPFS 우선 (현재 브라우저 OPFS 내용으로 클라우드 덮어쓰기)",
							],
							["merge", "병합 (양쪽 모두 보존 · 충돌 시 사본 생성)"],
						] as const
					).map(([val, label]) => (
						<label key={val} className="cds-radio">
							<input
								type="radio"
								name="initial-sync-strategy"
								data-testid={`cds-initial-strategy-${val}`}
								value={val}
								checked={initialSyncStrategy === val}
								onChange={() => setInitialSyncStrategy(val)}
								disabled={busy}
							/>
							<span>{label}</span>
						</label>
					))}
				</div>

				<div className="cds-subtitle">동기화 폴더</div>
				<div className="cds-checkbox-grid">
					{SELECTABLE_ROOT_DIRS.map((dir) => (
						<label key={dir} className="cds-checkbox">
							<input
								type="checkbox"
								data-testid={
									dir === "naia-settings"
										? "cds-root-naia-settings"
										: undefined
								}
								checked={selectedRoots.includes(dir)}
								onChange={() => toggleRoot(dir)}
								disabled={busy}
							/>
							<span>{formatRootLabel(dir)}</span>
						</label>
					))}
				</div>

				<div className="cds-subtitle">동기화 모드</div>
				<div className="cds-row">
					{(
						[
							["bidirectional", "양방향"],
							["upload", "올리기"],
							["download", "내려받기"],
						] as const
					).map(([val, label]) => (
						<label key={val} className="cds-radio">
							<input
								type="radio"
								name="sync-direction"
								value={val}
								checked={direction === val}
								onChange={() => setDirection(val)}
								disabled={busy}
							/>
							<span>{label}</span>
						</label>
					))}
				</div>

				<label className="cds-checkbox">
					<input
						type="checkbox"
						checked={propagateDeletes}
						onChange={(e) => setPropagateDeletes(e.target.checked)}
						disabled={busy}
					/>
					<span>삭제 전파 (대량 삭제 시 MASS_DELETE_GUARD 적용)</span>
				</label>
			</section>

			<section className="cds-actions">
				<button
					type="button"
					className="cds-btn secondary"
					onClick={() => void runPreview()}
					disabled={busy || !isConnected}
				>
					미리보기 (Dry-Run)
				</button>
				<button
					type="button"
					className="cds-btn primary"
					onClick={() => void runSync()}
					disabled={busy || !isConnected}
				>
					지금 동기화
				</button>
				{busy && (
					<button
						type="button"
						className="cds-btn danger"
						onClick={handleCancel}
					>
						취소
					</button>
				)}
			</section>

			{statusMessage && <div className="cds-status">{statusMessage}</div>}

			{pendingOverwritePaths && pendingOverwritePaths.length > 0 && (
				<section
					className="cds-section cds-warning"
					data-testid="cds-opfs-overwrite-warning"
					role="alert"
				>
					<div className="cds-subtitle">
						OPFS 덮어쓰기 경고 ({pendingOverwritePaths.length}건)
					</div>
					<div>
						현재 브라우저 OPFS의 기존 파일 {pendingOverwritePaths.length}건이
						클라우드 정본 내용으로 덮어쓰기(또는 삭제)됩니다. 계속 진행할까요?
					</div>
					<ul className="cds-list">
						{pendingOverwritePaths.slice(0, 5).map((p) => (
							<li key={p}>
								<code>{p}</code>
							</li>
						))}
						{pendingOverwritePaths.length > 5 && (
							<li>외 {pendingOverwritePaths.length - 5}건</li>
						)}
					</ul>
					<div className="cds-row">
						<button
							type="button"
							className="cds-btn danger"
							data-testid="cds-confirm-overwrite"
							disabled={busy}
							onClick={() =>
								void runSync(provider, { confirmedOverwrite: true })
							}
						>
							클라우드 정본으로 덮어쓰기 (확인)
						</button>
						<button
							type="button"
							className="cds-btn secondary"
							data-testid="cds-cancel-overwrite"
							disabled={busy}
							onClick={() => {
								setPendingOverwritePaths(null);
								setStatusMessage(
									"동기화를 취소했습니다. 기존 OPFS 내용을 그대로 유지합니다.",
								);
							}}
						>
							취소 (OPFS 유지)
						</button>
					</div>
				</section>
			)}

			{progress && busy && (
				<div className="cds-progress">
					<span>
						{progress.phase}: {progress.completed}/{progress.total}
						{progress.currentPath ? ` (${progress.currentPath})` : ""}
					</span>
				</div>
			)}

			{plan && (
				<section className="cds-section">
					<div className="cds-subtitle">
						미리보기 결과 ({actionableItems.length}건 변경 예정)
					</div>
					{plan.initialSyncDetected && (
						<div
							className="cds-hint"
							data-testid="cds-initial-canonical-banner"
						>
							기존 클라우드 ADK 폴더가 감지되었습니다 (원격 파일{" "}
							{plan.existingRemoteCount ?? 0}건).{" "}
							{plan.appliedInitialStrategy === "cloud-canonical"
								? "클라우드를 정본으로 OPFS에 내려받습니다 (로컬 초기 파일은 클라우드에 올리지 않음)."
								: plan.appliedInitialStrategy === "local-canonical"
									? "로컬 OPFS를 기준으로 클라우드에 올립니다."
									: "양쪽 파일을 병합하며 충돌 시 사본을 남깁니다."}
						</div>
					)}
					{plan.massDeleteBlocked && (
						<div className="cds-warning">{plan.massDeleteReason}</div>
					)}
					<ul className="cds-list">
						{actionableItems.map((item) => (
							<li key={item.path}>
								<code>[{item.action}]</code> {item.path}
							</li>
						))}
					</ul>
				</section>
			)}

			{conflicts.length > 0 && (
				<section className="cds-section">
					<div className="cds-subtitle">충돌 목록 ({conflicts.length})</div>
					<ul className="cds-list">
						{conflicts.map((c) => (
							<li key={`${c.path}-${c.detectedAt}`}>
								<strong>{c.path}</strong> → 보존 사본:{" "}
								<code>{c.conflictCopyPath}</code>
							</li>
						))}
					</ul>
				</section>
			)}

			{logs.length > 0 && (
				<section className="cds-section">
					<div className="cds-subtitle">최근 동기화 로그</div>
					<ul className="cds-list cds-logs">
						{logs.map((entry) => (
							<li key={entry.id} className={`cds-log-${entry.level}`}>
								<span>[{entry.level}]</span> {entry.message}
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}

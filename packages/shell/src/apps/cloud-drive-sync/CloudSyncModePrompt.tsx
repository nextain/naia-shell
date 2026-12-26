import { useEffect, useState } from "react";
import { appRegistry } from "../../lib/app-registry";
import { isWebMode } from "../../lib/web-runtime/web-assets";
import { getWebAuthenticatedUserId } from "../../lib/web-runtime/web-auth";
import { useAppStore } from "../../stores/app";
import {
	type CloudDriveBindingBound,
	type CloudDriveBindingResponse,
	applyRemoteBindingToLocal,
	fetchCloudDriveBinding,
} from "./cloud-drive-binding";
import { loadTokens } from "./oauth-pkce";
import { scaledFontSize } from "../../lib/ui-font-scale";

const CLOUD_DRIVE_SYNC_APP_ID = "land.naia.cloud-drive-sync";
const BROWSER_MODE_KEY_PREFIX = "naia.cloud-drive-sync.browser-mode.";

export type BrowserCloudSyncMode = "cloud" | "opfs-only";

export function getBrowserCloudSyncMode(
	userId: string,
): BrowserCloudSyncMode | null {
	try {
		if (typeof localStorage === "undefined") return null;
		const val = localStorage.getItem(`${BROWSER_MODE_KEY_PREFIX}${userId}`);
		if (val === "cloud" || val === "opfs-only") return val;
		return null;
	} catch {
		return null;
	}
}

export function setBrowserCloudSyncMode(
	userId: string,
	mode: BrowserCloudSyncMode,
): void {
	try {
		if (typeof localStorage === "undefined") return;
		localStorage.setItem(`${BROWSER_MODE_KEY_PREFIX}${userId}`, mode);
	} catch {
		// ignore storage failure
	}
}

export interface CloudSyncModePromptProps {
	ready: boolean;
	forceWebMode?: boolean;
	userIdOverride?: string;
	fetchBinding?: () => Promise<CloudDriveBindingResponse | null>;
}

export function CloudSyncModePrompt({
	ready,
	forceWebMode,
	userIdOverride,
	fetchBinding,
}: CloudSyncModePromptProps) {
	const appListVersion = useAppStore((s) => s.appListVersion);
	const activeApp = useAppStore((s) => s.activeApp);
	const setActiveApp = useAppStore((s) => s.setActiveApp);
	const [dismissed, setDismissed] = useState(false);
	const [remoteBinding, setRemoteBinding] =
		useState<CloudDriveBindingBound | null>(null);

	const userId = userIdOverride ?? getWebAuthenticatedUserId() ?? "";
	const webMode = forceWebMode ?? isWebMode();

	void appListVersion;
	const entitled = Boolean(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID));
	const shouldCheck =
		ready &&
		webMode &&
		Boolean(userId) &&
		!dismissed &&
		entitled &&
		activeApp !== CLOUD_DRIVE_SYNC_APP_ID &&
		getBrowserCloudSyncMode(userId) === null &&
		!loadTokens("google-drive") &&
		!loadTokens("onedrive");

	useEffect(() => {
		setDismissed(false);
		setRemoteBinding(null);
	}, [userId]);

	useEffect(() => {
		if (!shouldCheck) return;
		let alive = true;
		const loader = fetchBinding ?? fetchCloudDriveBinding;
		void loader().then((res) => {
			if (!alive) return;
			if (res && res.bound) {
				setRemoteBinding(res);
			}
		});
		return () => {
			alive = false;
		};
	}, [fetchBinding, shouldCheck]);

	if (!shouldCheck) return null;

	const providerLabel =
		remoteBinding?.provider === "onedrive"
			? "OneDrive"
			: remoteBinding?.provider === "google-drive"
				? "Google Drive"
				: "클라우드 드라이브";

	const handleUseCloud = () => {
		if (remoteBinding) {
			applyRemoteBindingToLocal(remoteBinding);
		}
		setBrowserCloudSyncMode(userId, "cloud");
		setDismissed(true);
		setActiveApp(CLOUD_DRIVE_SYNC_APP_ID);
	};

	const handleUseOpfsOnly = () => {
		setBrowserCloudSyncMode(userId, "opfs-only");
		setDismissed(true);
	};

	return (
		<div
			data-testid="cds-login-mode-prompt"
			role="dialog"
			aria-modal="true"
			aria-labelledby="cds-login-mode-prompt-title"
			style={{
				position: "fixed",
				inset: 0,
				zIndex: 99990,
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				background: "rgba(15, 23, 42, 0.65)",
				padding: "16px",
			}}
		>
			<div
				style={{
					maxWidth: "420px",
					width: "100%",
					borderRadius: "12px",
					padding: "20px",
					background: "#0f172a",
					border: "1px solid rgba(96, 165, 250, 0.35)",
					color: "#e5e7eb",
					boxShadow: "0 20px 50px rgba(0, 0, 0, 0.45)",
					display: "flex",
					flexDirection: "column",
					gap: "12px",
					fontSize: scaledFontSize(13),
					lineHeight: 1.5,
				}}
			>
				<h3
					id="cds-login-mode-prompt-title"
					style={{ margin: 0, fontSize: scaledFontSize(16), fontWeight: 600 }}
				>
					클라우드 드라이브 동기화 사용 여부
				</h3>
				{remoteBinding ? (
					<p
						style={{ margin: 0, color: "#cbd5e1" }}
						data-testid="cds-bound-device-summary"
					>
						이 계정에{" "}
						<strong>
							{providerLabel} ({remoteBinding.remoteFolder})
						</strong>{" "}
						동기화가 이미 연결되어 있습니다. 별도 설정 없이 이 기기에서도 바로
						이어서 사용하시겠습니까?
					</p>
				) : (
					<p style={{ margin: 0, color: "#cbd5e1" }}>
						이 계정에 <strong>클라우드 드라이브 동기화</strong>가 활성화되어
						있습니다. 다른 PC·브라우저와 같은 ADK 폴더를 이어서
						사용하시겠습니까?
					</p>
				)}
				<p style={{ margin: 0, fontSize: scaledFontSize(12), color: "#94a3b8" }}>
					사용 안 함을 선택하면 이 브라우저의 로컬 OPFS 저장소만 단독으로
					사용합니다. (언제든 좌측 앱에서 다시 연결하거나 해제할 수 있습니다.)
				</p>
				<div
					style={{
						display: "flex",
						gap: "8px",
						justifyContent: "flex-end",
						marginTop: "4px",
					}}
				>
					<button
						type="button"
						data-testid="cds-mode-choose-opfs"
						onClick={handleUseOpfsOnly}
						style={{
							padding: "8px 12px",
							borderRadius: "6px",
							border: "1px solid rgba(148, 163, 184, 0.35)",
							background: "rgba(148, 163, 184, 0.15)",
							color: "#e5e7eb",
							cursor: "pointer",
						}}
					>
						사용 안 함 (OPFS 단독)
					</button>
					<button
						type="button"
						data-testid="cds-mode-choose-cloud"
						onClick={handleUseCloud}
						style={{
							padding: "8px 14px",
							borderRadius: "6px",
							border: "1px solid #3b82f6",
							background: "#2563eb",
							color: "#ffffff",
							fontWeight: 600,
							cursor: "pointer",
						}}
					>
						{remoteBinding ? "바로 사용 (자동 연결)" : "클라우드 동기화 사용"}
					</button>
				</div>
			</div>
		</div>
	);
}

import { useCallback, useEffect, useState } from "react";
import { t } from "../lib/i18n";
import {
	type WebGpuVoxCpm2CacheStatus,
	type WebGpuVoxCpm2Progress,
	checkWebGpuVoxCpm2Eligibility,
	clearWebGpuVoxCpm2Cache,
	getWebGpuVoxCpm2CacheStatus,
	getWebGpuVoxCpm2Runtime,
	loadWebGpuVoxCpm2Config,
	saveWebGpuVoxCpm2Config,
} from "../lib/tts/webgpu-voxcpm2";

export interface WebGpuVoxCpm2SettingsSectionProps {
	activeLlmProvider: string;
	enabled: boolean;
	onEnabledChange: (enabled: boolean) => void;
}

function formatMb(bytes: number): string {
	return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export function WebGpuVoxCpm2SettingsSection({
	activeLlmProvider,
	enabled,
	onEnabledChange,
}: WebGpuVoxCpm2SettingsSectionProps) {
	const [cacheStatus, setCacheStatus] =
		useState<WebGpuVoxCpm2CacheStatus | null>(null);
	const [progress, setProgress] = useState<WebGpuVoxCpm2Progress | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const eligibility = checkWebGpuVoxCpm2Eligibility({ activeLlmProvider });
	const eligibilityMessage = !eligibility.allowed
		? eligibility.reason === "webllm-vram-conflict"
			? t("settings.browserVoice.vramConflict")
			: t("settings.browserVoice.unsupported")
		: "";

	const refreshCache = useCallback(async () => {
		const status = await getWebGpuVoxCpm2CacheStatus();
		setCacheStatus(status);
	}, []);

	useEffect(() => {
		void refreshCache();
	}, [refreshCache]);

	const handleToggle = async (nextEnabled: boolean) => {
		setError(null);
		if (nextEnabled && !eligibility.allowed) {
			setError(eligibilityMessage || t("settings.browserVoice.enableError"));
			return;
		}
		saveWebGpuVoxCpm2Config({ enabled: nextEnabled });
		if (!nextEnabled) {
			await getWebGpuVoxCpm2Runtime().dispose();
		}
		onEnabledChange(nextEnabled);
	};

	const handlePreload = async () => {
		setError(null);
		setBusy(true);
		try {
			await getWebGpuVoxCpm2Runtime().preload({
				activeLlmProvider,
				onProgress: (p) => setProgress(p),
			});
			await refreshCache();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const handleClearCache = async () => {
		setError(null);
		setBusy(true);
		try {
			await clearWebGpuVoxCpm2Cache();
			setProgress(null);
			await refreshCache();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const cfg = loadWebGpuVoxCpm2Config();

	return (
		<div
			className="settings-field"
			style={{ gridColumn: "1 / -1" }}
			data-testid="webgpu-voxcpm2-section"
		>
			<label
				style={{
					display: "flex",
					alignItems: "center",
					gap: 8,
					cursor: eligibility.allowed ? "pointer" : "not-allowed",
				}}
			>
				<input
					type="checkbox"
					data-ui-control="switch"
					data-testid="webgpu-voxcpm2-toggle"
					checked={enabled && eligibility.allowed}
					disabled={!eligibility.allowed || busy}
					onChange={(e) => void handleToggle(e.target.checked)}
				/>
				<span>{t("settings.browserVoice.toggleLabel")}</span>
			</label>

			{!eligibility.allowed && (
				<p
					className="settings-hint"
					data-testid={
						eligibility.reason === "webllm-vram-conflict"
							? "webgpu-voxcpm2-vram-guard"
							: "webgpu-voxcpm2-unsupported"
					}
					style={{ color: "var(--warning, #d97706)", marginTop: 4 }}
				>
					{eligibilityMessage}
				</p>
			)}

			{eligibility.allowed && enabled && (
				<div
					style={{
						marginTop: 6,
						display: "flex",
						flexDirection: "column",
						gap: 6,
					}}
				>
					<p className="settings-hint" style={{ margin: 0 }}>
						{t("settings.browserVoice.description")}
						{cacheStatus?.supported
							? ` ${t("settings.browserVoice.cacheStatus", {
									cached: formatMb(cacheStatus.cachedBytes),
									total: formatMb(cacheStatus.totalExpectedBytes),
								})}`
							: ""}
					</p>
					<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
						<button
							type="button"
							className="onboarding-next-btn"
							style={{ fontSize: "0.82em", padding: "4px 12px" }}
							data-testid="webgpu-voxcpm2-preload"
							disabled={busy}
							onClick={() => void handlePreload()}
						>
							{busy
								? t("settings.browserVoice.preparing")
								: t("settings.browserVoice.preloadButton")}
						</button>
						<button
							type="button"
							className="voice-preview-btn"
							style={{ fontSize: "0.82em", padding: "4px 12px" }}
							data-testid="webgpu-voxcpm2-clear-cache"
							disabled={busy}
							onClick={() => void handleClearCache()}
						>
							{t("settings.browserVoice.clearCache")}
						</button>
					</div>
					{progress && (
						<p
							className="settings-hint"
							data-testid="webgpu-voxcpm2-progress"
							style={{ margin: 0 }}
						>
							{progress.message} ({progress.percent}%)
						</p>
					)}
					{cfg.useReferenceAudio && (
						<p className="settings-hint" style={{ margin: 0 }}>
							{t("settings.browserVoice.refAudioHint")}
						</p>
					)}
				</div>
			)}

			{error && (
				<p
					className="settings-hint"
					data-testid="webgpu-voxcpm2-error"
					style={{ color: "var(--danger, #dc2626)", marginTop: 4 }}
				>
					{error}
				</p>
			)}
		</div>
	);
}

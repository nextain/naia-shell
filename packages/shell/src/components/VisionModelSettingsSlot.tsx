import { useEffect, useMemo, useState } from "react";
import type { AppConfig } from "../lib/config";
import { getLocale, t } from "../lib/i18n";
import { listLlmProviders } from "../lib/llm/registry";
import {
	type VisionSlotConfigInput,
	buildVisionSlotViewModel,
	resolveVisionSlot,
	supportsVisionInput,
} from "../lib/llm/vision-router";
import { Logger } from "../lib/logger";
import "./MasterBridgeAndVisionUi.css";

const CUSTOM_VISION_MODEL_SENTINEL = "__custom_vision_model__";

export interface VisionModelSettingsSlotProps {
	config: VisionSlotConfigInput;
	locale?: string;
	mainCapabilities?: readonly string[];
	onChangeVisionModel: (updates: {
		visionProvider?: AppConfig["visionProvider"];
		visionModel?: string;
	}) => void;
	disabled?: boolean;
}

export function VisionModelSettingsSlot({
	config,
	locale,
	mainCapabilities,
	onChangeVisionModel,
	disabled = false,
}: VisionModelSettingsSlotProps) {
	const activeLocale = locale ?? getLocale();
	const resolution = useMemo(
		() => resolveVisionSlot(config, { mainCapabilities }),
		[
			config.provider,
			config.model,
			config.visionProvider,
			config.visionModel,
			mainCapabilities,
		],
	);
	const viewModel = useMemo(
		() => buildVisionSlotViewModel(config, activeLocale, { mainCapabilities }),
		[
			config.provider,
			config.model,
			config.visionProvider,
			config.visionModel,
			activeLocale,
			mainCapabilities,
		],
	);

	const providers = useMemo(() => listLlmProviders(), []);
	const selectedProvider = (config.visionProvider ?? "").trim();
	const selectedModel = (config.visionModel ?? "").trim();

	const providerModels = useMemo(() => {
		if (!selectedProvider) return [];
		const meta = providers.find((p) => p.id === selectedProvider);
		if (!meta) return [];
		const visionOnly = meta.models.filter((m) =>
			supportsVisionInput(meta.id, m.id, m.capabilities),
		);
		return visionOnly.length > 0 ? visionOnly : meta.models;
	}, [providers, selectedProvider]);

	const modelMatchesList = useMemo(
		() =>
			selectedModel.length > 0 &&
			providerModels.some((m) => m.id === selectedModel),
		[providerModels, selectedModel],
	);

	const [customModelMode, setCustomModelMode] = useState<boolean>(
		() => selectedModel.length > 0 && !modelMatchesList,
	);

	useEffect(() => {
		if (selectedModel.length > 0 && !modelMatchesList) {
			setCustomModelMode(true);
		} else if (selectedModel.length === 0 && providerModels.length > 0) {
			setCustomModelMode(false);
		}
	}, [selectedModel, modelMatchesList, providerModels.length]);

	const selectModelValue =
		customModelMode || (selectedModel.length > 0 && !modelMatchesList)
			? CUSTOM_VISION_MODEL_SENTINEL
			: selectedModel;

	const badgeToneClass =
		resolution.mode === "auto_main"
			? "naia-b3-badge--ok"
			: resolution.mode === "delegated_vision"
				? "naia-b3-badge--info"
				: "naia-b3-badge--warn";

	const handleProviderSelect = (nextProviderRaw: string) => {
		const nextProvider = nextProviderRaw.trim() as
			| AppConfig["visionProvider"]
			| "";
		Logger.debug("VisionModelSettingsSlot", "vision provider changed", {
			nextProvider: nextProvider || "none",
		});
		if (!nextProvider) {
			setCustomModelMode(false);
			onChangeVisionModel({
				visionProvider: undefined,
				visionModel: undefined,
			});
			return;
		}
		const meta = providers.find((p) => p.id === nextProvider);
		const candidates = meta
			? meta.models.filter((m) =>
					supportsVisionInput(meta.id, m.id, m.capabilities),
				)
			: [];
		const fallbackModel =
			candidates[0]?.id ?? meta?.defaultModel ?? meta?.models[0]?.id ?? "";
		setCustomModelMode(fallbackModel.length === 0);
		onChangeVisionModel({
			visionProvider: nextProvider,
			visionModel: fallbackModel || undefined,
		});
	};

	const handleModelSelect = (nextModelRaw: string) => {
		if (nextModelRaw === CUSTOM_VISION_MODEL_SENTINEL) {
			setCustomModelMode(true);
			return;
		}
		setCustomModelMode(false);
		const trimmed = nextModelRaw.trim();
		Logger.debug("VisionModelSettingsSlot", "vision model selected", {
			provider: selectedProvider,
			model: trimmed || "none",
		});
		onChangeVisionModel({
			visionProvider: (selectedProvider || undefined) as
				| AppConfig["visionProvider"]
				| undefined,
			visionModel: trimmed || undefined,
		});
	};

	const handleClear = () => {
		Logger.debug("VisionModelSettingsSlot", "vision slot cleared");
		setCustomModelMode(false);
		onChangeVisionModel({
			visionProvider: undefined,
			visionModel: undefined,
		});
	};

	return (
		<section
			className="naia-b3-card"
			data-testid="vision-model-settings-slot"
			data-vision-mode={resolution.mode}
			aria-label={t("settings.visionSlot.title")}
		>
			<div className="naia-b3-header">
				<h4 className="naia-b3-title">{t("settings.visionSlot.title")}</h4>
				<div className="naia-b3-badge-row">
					<span
						className={`naia-b3-badge ${badgeToneClass}`}
						data-testid="vision-slot-status-badge"
					>
						{viewModel.badgeText}
					</span>
					{resolution.mode === "auto_main" && (
						<span
							className="naia-b3-badge naia-b3-badge--neutral"
							data-testid="vision-slot-autolink-model"
						>
							{t("settings.visionSlot.autoLinkedModel", {
								model: resolution.model,
							})}
						</span>
					)}
				</div>
			</div>

			{resolution.mode === "auto_main" ? (
				<p className="naia-b3-helper" data-testid="vision-slot-helper">
					{viewModel.helperText}
				</p>
			) : (
				<>
					{viewModel.showUnconfiguredWarning ? (
						<div
							className="naia-b3-alert"
							role="alert"
							data-testid="vision-slot-unconfigured-warning"
						>
							<span>{viewModel.helperText}</span>
						</div>
					) : (
						<p className="naia-b3-helper" data-testid="vision-slot-helper">
							{viewModel.helperText}
						</p>
					)}

					<div className="naia-b3-grid">
						<div className="naia-b3-field">
							<label htmlFor="vision-provider-select">
								{t("settings.visionSlot.providerLabel")}
							</label>
							<select
								id="vision-provider-select"
								className="naia-b3-control"
								data-testid="vision-provider-select"
								data-track-id="web.settings-vision.select-provider"
								value={selectedProvider}
								disabled={disabled}
								onChange={(e) => handleProviderSelect(e.target.value)}
							>
								<option value="">
									{t("settings.visionSlot.providerPlaceholder")}
								</option>
								{providers.map((p) => (
									<option key={p.id} value={p.id} disabled={p.disabled}>
										{p.name}
									</option>
								))}
								{selectedProvider &&
									!providers.some((p) => p.id === selectedProvider) && (
										<option value={selectedProvider}>{selectedProvider}</option>
									)}
							</select>
						</div>

						<div className="naia-b3-field">
							<label htmlFor="vision-model-select">
								{t("settings.visionSlot.modelLabel")}
							</label>
							{providerModels.length > 0 ? (
								<>
									<select
										id="vision-model-select"
										className="naia-b3-control"
										data-testid="vision-model-select"
										data-track-id="web.settings-vision.select-model"
										value={selectModelValue}
										disabled={disabled || !selectedProvider}
										onChange={(e) => handleModelSelect(e.target.value)}
									>
										<option value="">
											{t("settings.visionSlot.modelPlaceholder")}
										</option>
										{providerModels.map((m) => (
											<option key={m.id} value={m.id}>
												{m.label || m.id}
											</option>
										))}
										<option value={CUSTOM_VISION_MODEL_SENTINEL}>
											{t("settings.visionSlot.customModelOption")}
										</option>
									</select>
									{selectModelValue === CUSTOM_VISION_MODEL_SENTINEL && (
										<input
											id="vision-model-custom-input"
											type="text"
											className="naia-b3-control"
											data-testid="vision-model-custom-input"
											value={selectedModel}
											disabled={disabled || !selectedProvider}
											placeholder={t(
												"settings.visionSlot.customModelPlaceholder",
											)}
											onChange={(e) =>
												onChangeVisionModel({
													visionProvider: (selectedProvider || undefined) as
														| AppConfig["visionProvider"]
														| undefined,
													visionModel: e.target.value.trim() || undefined,
												})
											}
										/>
									)}
								</>
							) : (
								<input
									id="vision-model-select"
									type="text"
									className="naia-b3-control"
									data-testid="vision-model-input"
									value={selectedModel}
									disabled={disabled || !selectedProvider}
									placeholder={t("settings.visionSlot.customModelPlaceholder")}
									onChange={(e) =>
										onChangeVisionModel({
											visionProvider: (selectedProvider || undefined) as
												| AppConfig["visionProvider"]
												| undefined,
											visionModel: e.target.value.trim() || undefined,
										})
									}
								/>
							)}
						</div>
					</div>

					{(selectedProvider || selectedModel) && (
						<div className="naia-b3-actions">
							<button
								type="button"
								className="naia-b3-btn"
								data-testid="vision-slot-clear-btn"
								data-track-id="web.settings-vision.clear"
								disabled={disabled}
								onClick={handleClear}
							>
								{t("settings.visionSlot.clear")}
							</button>
						</div>
					)}
				</>
			)}
		</section>
	);
}

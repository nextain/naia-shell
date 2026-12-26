import { t } from "../lib/i18n";
import { formatShortcutTextForPlatform } from "../lib/platform-shortcuts";
import {
	patchUiPreferences,
	UI_PREFERENCE_KEYS,
	useUiPreference,
} from "../lib/ui-preferences";
import { useAppStore } from "../stores/app";

export function AvatarConversationSettings() {
	const { aiInterferenceEnabled, toggleAiInterferenceEnabled } = useAppStore();
	const chatMode = useUiPreference<"app" | "workspace">(
		UI_PREFERENCE_KEYS.chatMode,
		"app",
	);
	return (
		<div className="settings-chat-options">
			<button data-track-id="web.avatar-conversation-settings.toggle-interference"
				type="button"
				role="switch"
				data-testid="avatar-interference"
				aria-checked={aiInterferenceEnabled}
				onClick={toggleAiInterferenceEnabled}
			>
				{formatShortcutTextForPlatform(
					aiInterferenceEnabled
						? t("ai.interferenceOn")
						: t("ai.interferenceOff"),
				)}
				<span aria-hidden="true" className="settings-switch" />
			</button>
			<div
				className="settings-appearances"
				role="group"
				aria-label={t("settings.avatarChat")}
			>
				{(["app", "workspace"] as const).map((mode) => (
					<button data-track-id="web.avatar-conversation-settings.update-chat-layout"
						type="button"
						key={mode}
						data-testid={"avatar-mode-" + mode}
						aria-pressed={chatMode === mode}
						data-usage-event={
							mode === "app"
								? "app-main-content.set-chat-mode-1.click"
								: "app-main-content.set-chat-mode-2.click"
						}
						onClick={() =>
							void patchUiPreferences({ [UI_PREFERENCE_KEYS.chatMode]: mode })
						}
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							width="22"
							height="22"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.6"
						>
							<rect x="4" y="2" width="16" height="20" rx="4" />
							<rect
								x="7"
								y={mode === "app" ? 13 : 5}
								width="10"
								height={mode === "app" ? 6 : 14}
								rx="2"
								fill="currentColor"
							/>
						</svg>
						{mode === "app"
							? t("hardkoG1a.layout.leftCompact")
							: t("hardkoG1a.layout.leftFill")}
					</button>
				))}
			</div>
		</div>
	);
}

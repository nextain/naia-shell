import { getCameraActions } from "../lib/avatar/camera-actions";
import { nvaGestureShortcutLabel } from "../lib/avatar/nva-action-hotkeys";
import { getLocale, t, type TranslationKey } from "../lib/i18n";
import { useCascadeAvatarStore } from "../stores/cascade-avatar";

interface Props {
	onManualAction?: (key: string) => void;
}

const STANDARD_NVA_GESTURE_KEYS: Record<string, TranslationKey> = {
	greeting: "nvaGesture.greeting",
	happy: "nvaGesture.happy",
	guidance: "nvaGesture.guidance",
	idea: "nvaGesture.idea",
	briefing: "nvaGesture.briefing",
	motion: "nvaGesture.motion",
	wave: "nvaGesture.wave",
	nod: "nvaGesture.nod",
	surprised: "nvaGesture.surprised",
	thinking: "nvaGesture.thinking",
	shy: "nvaGesture.shy",
};

const HANGUL_RE = /[\uac00-\ud7af]/;

export function resolveNvaGestureLabel(action: {
	key: string;
	label: string;
	labels?: Record<string, string>;
}): string {
	const locale = getLocale();
	const explicit = action.labels?.[locale]?.trim();
	if (explicit) return explicit;
	const i18nKey = STANDARD_NVA_GESTURE_KEYS[action.key.trim().toLowerCase()];
	if (i18nKey) {
		const translated = t(i18nKey);
		if (!action.label.trim()) return translated;
		if (HANGUL_RE.test(action.label) && !HANGUL_RE.test(translated)) {
			return translated;
		}
	}
	return action.label;
}

/** Active NVA gestures beside the chat input, with the corresponding shortcut. */
export function NvaGestureActions({ onManualAction }: Props) {
	const renderer = useCascadeAvatarStore((state) => state.renderer);
	const actions = renderer ? getCameraActions().getGestureActions() : [];
	if (actions.length === 0) return null;
	const label = t("ai.avatarGestures");

	return (
		<fieldset className="nva-gesture-actions" data-testid="nva-gesture-actions">
			<legend className="nva-gesture-actions__legend">{label}</legend>
			{actions.map((action, index) => {
				const displayLabel = resolveNvaGestureLabel(
					action as { key: string; label: string; labels?: Record<string, string> },
				);
				const shortcut = nvaGestureShortcutLabel(index);
				const accessibleName = shortcut
					? `${displayLabel} (${shortcut})`
					: displayLabel;
				return (
					<button
						key={action.key}
						type="button"
						className="nva-gesture-actions__button"
						aria-label={accessibleName}
						title={accessibleName}
						data-nva-gesture-key={action.key}
						data-usage-event="nva-gesture-actions.on-manual-action-1.click"
						onClick={() => {
							const cameraActions = getCameraActions();
							if (!useCascadeAvatarStore.getState().renderer) return;
							if (
								!cameraActions
									.getGestureActions()
									.some((currentAction) => currentAction.key === action.key)
							)
								return;
							void cameraActions
								.playAction(action.key)
								.then((started) => {
									if (started) onManualAction?.(action.key);
								})
								.catch(() => {});
						}}
					>
						<span className="nva-gesture-actions__label">{displayLabel}</span>
						{shortcut && (
							<kbd className="nva-gesture-actions__shortcut">{shortcut}</kbd>
						)}
					</button>
				);
			})}
		</fieldset>
	);
}

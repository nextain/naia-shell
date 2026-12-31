import {
	type KeyboardEvent as ReactKeyboardEvent,
	useEffect,
	useLayoutEffect,
	useReducer,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { getCameraActions } from "../lib/avatar/camera-actions";
import { nvaGestureShortcutLabel } from "../lib/avatar/nva-action-hotkeys";
import { getLocale, t, type TranslationKey } from "../lib/i18n";
import { useCascadeAvatarStore } from "../stores/cascade-avatar";
import { ShellIcon } from "./ShellIcon";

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

export function NvaIdleGestureEditor({ settings = false }: { settings?: boolean }) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [, refresh] = useReducer((value: number) => value + 1, 0);
	const renderer = useCascadeAvatarStore((state) => state.renderer);
	const actions = renderer ? getCameraActions().getGestureActions() : [];
	if (actions.length === 0) return null;
	const selected = renderer
		?.getIdleGestureActions?.()
		.map((action) => action.key);
	if (!selected || !renderer?.setIdleGestureKeys || isKioskDemo()) return null;
	const apply = (keys: string[] | null) => {
		renderer?.setIdleGestureKeys?.(keys);
		refresh();
	};

	return (
		<>
			<button
				type="button"
				className={settings ? "settings-branch" : "nva-gesture-actions__button"}
				aria-haspopup="dialog"
				data-track-id="chat.idle.open"
				data-usage-event="nva-gesture-actions.idle.click"
				onClick={() => {
					refresh();
					dialog.current?.showModal();
				}}
			>
				{t("nvaGesture.idle")} · {selected.length}
			</button>
			<dialog
				ref={dialog}
				className="nva-idle"
				aria-label={t("nvaGesture.idle")}
			>
				<strong>{t("nvaGesture.idle")}</strong>
				{actions.map((action) => (
					<label key={action.key}>
						<input
							type="checkbox"
							data-usage-event="nva-gesture-actions.toggle.change"
							checked={selected.includes(action.key)}
							onChange={(event) =>
								apply(
									event.target.checked
										? [...selected, action.key]
										: selected.filter((key) => key !== action.key),
								)
							}
						/>
						{resolveNvaGestureLabel(action)}
					</label>
				))}
				<footer>
					<button
						type="button"
						aria-pressed={!selected.length}
						data-track-id="chat.idle.only"
						data-usage-event="nva-gesture-actions.only.click"
						onClick={() => apply([])}
					>
						{t("nvaGesture.only")}
					</button>
					<button
						type="button"
						data-track-id="chat.idle.reset"
						data-usage-event="nva-gesture-actions.reset.click"
						onClick={() => apply(null)}
					>
						{t("general.reset")}
					</button>
					<button
						type="button"
						data-track-id="chat.idle.close"
						data-usage-event="nva-gesture-actions.close.click"
						onClick={() => dialog.current?.close()}
					>
						{t("shellUi.close")}
					</button>
				</footer>
			</dialog>
		</>
	);
}

/** Compact gesture popover trigger inside the chat input bar. */
export function NvaGestureActions({ onManualAction }: Props) {
	const [open, setOpen] = useState(false);
	const [popoverStyle, setPopoverStyle] = useState<
		{ bottom: number; right: number } | null
	>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const toggleRef = useRef<HTMLButtonElement>(null);
	const popoverRef = useRef<HTMLDivElement>(null);
	const pendingFocusRef = useRef<"first" | "last" | null>(null);
	const renderer = useCascadeAvatarStore((state) => state.renderer);
	const actions = renderer ? getCameraActions().getGestureActions() : [];

	const getEnabledMenuItems = () => {
		const popover = popoverRef.current;
		if (!popover) return [];
		return Array.from(
			popover.querySelectorAll<HTMLButtonElement>(
				'[role="menuitem"]:not([disabled])',
			),
		).filter((item) => item.getAttribute("aria-disabled") !== "true");
	};

	const focusMenuItem = (item?: HTMLButtonElement) => {
		item?.focus({ preventScroll: true });
		item?.scrollIntoView?.({ block: "nearest" });
	};

	const closeAndFocusTrigger = () => {
		setOpen(false);
		toggleRef.current?.focus({ preventScroll: true });
	};

	const computePopoverStyle = () => {
		const rect = toggleRef.current?.getBoundingClientRect();
		if (!rect || (rect.width === 0 && rect.height === 0)) {
			return null;
		}
		const inputBar = toggleRef.current?.closest(".chat-input-bar");
		const inputBarTop = inputBar?.getBoundingClientRect().top;
		const anchorTop =
			typeof inputBarTop === "number" && inputBarTop > 0
				? Math.min(rect.top, inputBarTop)
				: rect.top;
		const bottom = Math.max(12, Math.round(window.innerHeight - anchorTop + 8));
		const right = Math.max(12, Math.round(window.innerWidth - rect.right));
		return { bottom, right };
	};

	const openMenuWithFocus = (target: "first" | "last") => {
		pendingFocusRef.current = target;
		setPopoverStyle(computePopoverStyle());
		setOpen(true);
	};

	const activateAction = (actionKey: string) => {
		closeAndFocusTrigger();
		const cameraActions = getCameraActions();
		if (!useCascadeAvatarStore.getState().renderer) return;
		if (
			!cameraActions
				.getGestureActions()
				.some((currentAction) => currentAction.key === actionKey)
		)
			return;
		void cameraActions
			.playAction(actionKey)
			.then((started) => {
				if (started) onManualAction?.(actionKey);
			})
			.catch(() => {});
	};

	const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		const items = getEnabledMenuItems();
		if (event.key === "ArrowDown") {
			event.preventDefault();
			if (items.length === 0) return;
			const currentIndex = items.indexOf(
				document.activeElement as HTMLButtonElement,
			);
			const nextIndex =
				currentIndex === -1 ? 0 : (currentIndex + 1) % items.length;
			focusMenuItem(items[nextIndex]);
			return;
		}
		if (event.key === "ArrowUp") {
			event.preventDefault();
			if (items.length === 0) return;
			const currentIndex = items.indexOf(
				document.activeElement as HTMLButtonElement,
			);
			const prevIndex =
				currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
			focusMenuItem(items[prevIndex]);
			return;
		}
		if (event.key === "Home") {
			event.preventDefault();
			focusMenuItem(items[0]);
			return;
		}
		if (event.key === "End") {
			event.preventDefault();
			focusMenuItem(items[items.length - 1]);
			return;
		}
		if (event.key === "Escape" || event.key === "Tab") {
			event.preventDefault();
			event.stopPropagation();
			closeAndFocusTrigger();
		}
	};

	useLayoutEffect(() => {
		if (!open) {
			setPopoverStyle(null);
			return;
		}
		const updatePosition = () => {
			setPopoverStyle(computePopoverStyle());
		};
		updatePosition();
		window.addEventListener("resize", updatePosition);
		window.addEventListener("scroll", updatePosition, true);
		return () => {
			window.removeEventListener("resize", updatePosition);
			window.removeEventListener("scroll", updatePosition, true);
		};
	}, [open]);

	const isPortaled = Boolean(popoverStyle && typeof document !== "undefined");

	useEffect(() => {
		if (!open) {
			pendingFocusRef.current = null;
			return;
		}
		const focusTarget = pendingFocusRef.current ?? "first";
		const focusInitialItem = () => {
			const items = getEnabledMenuItems();
			if (items.length === 0) return;
			const target =
				focusTarget === "last" ? items[items.length - 1] : items[0];
			focusMenuItem(target);
		};
		focusInitialItem();
		const rafId = window.requestAnimationFrame(() => {
			const popover = popoverRef.current;
			if (popover && !popover.contains(document.activeElement)) {
				focusInitialItem();
			}
		});
		return () => window.cancelAnimationFrame(rafId);
	}, [open, isPortaled]);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				closeAndFocusTrigger();
			}
		};
		const onOutsidePointer = (event: Event) => {
			const target = event.target as Node | null;
			if (!target) return;
			if (
				containerRef.current?.contains(target) ||
				popoverRef.current?.contains(target)
			) {
				return;
			}
			setOpen(false);
		};
		document.addEventListener("keydown", onKeyDown);
		document.addEventListener("pointerdown", onOutsidePointer);
		document.addEventListener("mousedown", onOutsidePointer);
		return () => {
			document.removeEventListener("keydown", onKeyDown);
			document.removeEventListener("pointerdown", onOutsidePointer);
			document.removeEventListener("mousedown", onOutsidePointer);
		};
	}, [open]);

	if (actions.length === 0) return null;
	const label = t("ai.avatarGestures");

	const popoverNode = open ? (
		<div
			ref={popoverRef}
			className="nva-gesture-actions__popover"
			role="menu"
			aria-label={label}
			data-testid="nva-gesture-popover"
			onKeyDown={handleMenuKeyDown}
			style={
				popoverStyle
					? {
							position: "fixed",
							bottom: `${popoverStyle.bottom}px`,
							right: `${popoverStyle.right}px`,
							zIndex: 9999,
						}
					: undefined
			}
		>
			{actions.map((action, index) => {
				const displayLabel = resolveNvaGestureLabel(
					action as {
						key: string;
						label: string;
						labels?: Record<string, string>;
					},
				);
				const shortcut = nvaGestureShortcutLabel(index);
				const accessibleName = shortcut
					? `${displayLabel} (${shortcut})`
					: displayLabel;
				return (
					<button
						key={action.key}
						type="button"
						role="menuitem"
						tabIndex={-1}
						className="nva-gesture-actions__button"
						aria-label={accessibleName}
						title={accessibleName}
						data-nva-gesture-key={action.key}
						data-track-id="web_app.chat.gesture_action_play"
						data-usage-event="nva-gesture-actions.on-manual-action-1.click"
						onClick={() => activateAction(action.key)}
						onKeyDown={(event) => {
							if (event.key === "Enter" || event.key === " ") {
								event.preventDefault();
								activateAction(action.key);
							}
						}}
					>
						<span className="nva-gesture-actions__label">{displayLabel}</span>
						{shortcut && (
							<kbd className="nva-gesture-actions__shortcut">{shortcut}</kbd>
						)}
					</button>
				);
			})}
		</div>
	) : null;

	return (
		<div
			ref={containerRef}
			className="nva-gesture-actions"
			data-testid="nva-gesture-actions"
		>
			<button
				ref={toggleRef}
				type="button"
				className={`nva-gesture-actions__toggle${open ? " nva-gesture-actions__toggle--open" : ""}`}
				data-testid="nva-gesture-popover-toggle"
				data-track-id="web_app.chat.gesture_popover_toggle"
				aria-label={label}
				title={label}
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => {
					if (open) {
						setOpen(false);
					} else {
						openMenuWithFocus("first");
					}
				}}
				onKeyDown={(event) => {
					if (event.key === "ArrowDown") {
						event.preventDefault();
						openMenuWithFocus("first");
					} else if (event.key === "ArrowUp") {
						event.preventDefault();
						openMenuWithFocus("last");
					}
				}}
			>
				<ShellIcon name="spark" size={18} />
			</button>
			{popoverNode &&
				(isPortaled ? createPortal(popoverNode, document.body) : popoverNode)}
		</div>
	);
}

import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { usePaymentLinksHidden } from "../lib/distribution";
import { t } from "../lib/i18n";
import { WEB_HOME_ACTION_STORE } from "../lib/web-home-pins";
import { AppArt } from "./IconPack";
import { ShellIcon } from "./ShellIcon";
import "./WebQuickDialog.css";

export function WebQuickDialog({
	title,
	icon,
	onClose,
	children,
}: {
	title: string;
	icon: ReactNode;
	onClose: () => void;
	children: ReactNode;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	const id = useId();
	useEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		const opener = document.activeElement;
		dialog.showModal();
		return () => {
			dialog.close();
			if (opener instanceof HTMLElement && opener.isConnected) {
				opener.focus({ preventScroll: true });
			}
		};
	}, []);
	return createPortal(
		<dialog
			ref={ref}
			className="web-quick-dialog"
			data-testid="web-quick-dialog"
			aria-labelledby={id}
			onCancel={(e) => {
				e.preventDefault();
				onClose();
			}}
			onPointerDown={(e) => {
				if (e.target === e.currentTarget) {
					e.preventDefault();
					onClose();
				}
			}}
		>
			<div>
				<header>
					<span aria-hidden="true">{icon}</span>
					<h2 id={id}>{title}</h2>
					<button
						type="button"
						aria-label={t("shellUi.close")}
						data-track-id="web.quick.close"
						onClick={onClose}
					>
						<ShellIcon name="close" />
					</button>
				</header>
				{children}
			</div>
		</dialog>,
		document.body,
	);
}

export function WebAddAppDialog({
	onClose,
	onStore,
}: { onClose: () => void; onStore: () => void }) {
	const hidden = usePaymentLinksHidden();
	return (
		<WebQuickDialog
			title={t("appbar.addApp")}
			onClose={onClose}
			icon={
				<AppArt id={WEB_HOME_ACTION_STORE} size={48}>
					<ShellIcon name="plus" />
				</AppArt>
			}
		>
			<p>{t(hidden ? "webAppInstall.unavailable" : "webAppInstall.browse")}</p>
			{!hidden && (
				<button
					type="button"
					data-track-id="web.quick.store"
					onClick={() => {
						onClose();
						onStore();
					}}
				>
					{t("appbar.appStore")}
				</button>
			)}
		</WebQuickDialog>
	);
}

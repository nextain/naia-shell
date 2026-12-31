import { useEffect, useRef, useState } from "react";
import { ShellIcon } from "../../components/ShellIcon";
import { t } from "../../lib/i18n";
import { GalleryButton } from "./GalleryButton";

export const SHOW_PUBLIC_CARD_ART = "naia:show-public-card-art";

/** The hosted card editor requires a trusted origin. Public artwork does not. */
export function CardGuestGallery() {
	const [open, setOpen] = useState(false);
	const dialog = useRef<HTMLDialogElement>(null);
	useEffect(() => {
		const show = () => setOpen(true);
		window.addEventListener(SHOW_PUBLIC_CARD_ART, show);
		return () => window.removeEventListener(SHOW_PUBLIC_CARD_ART, show);
	}, []);
	useEffect(() => {
		const el = dialog.current;
		if (open && el && !el.open) el.showModal();
	}, [open]);
	if (!open) return null;
	return (
		<dialog
			ref={dialog}
			className="catalog-sheet card-guest-gallery"
			aria-labelledby="card-guest-title"
			aria-describedby="card-guest-detail"
			onClose={() => setOpen(false)}
		>
			<header>
				<h2 id="card-guest-title">{t("characterTheme.cardsTitle")}</h2>
				<button
					type="button"
					data-track-id="web.card-guest.close"
					aria-label={t("appbar.closeApp")}
					onClick={() => dialog.current?.close()}
				>
					<ShellIcon name="close" size={20} />
				</button>
			</header>
			<p id="card-guest-detail">{t("design.cardSecureOrigin")}</p>
			<div className="card-guest-choices">
				<GalleryButton kind="avatar" />
				<GalleryButton kind="theme" />
			</div>
		</dialog>
	);
}

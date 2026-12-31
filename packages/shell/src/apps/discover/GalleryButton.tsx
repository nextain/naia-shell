import { lazy, Suspense, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../lib/i18n";
import { ShellIcon } from "../../components/ShellIcon";
import "./discover.css";

const Discover = lazy(() => import("./Discover"));
export interface GalleryIntent {
	kind: "avatar" | "theme" | "backdrop";
	onBundled?: (filename: string) => Promise<void>;
	onImport?: (file: File) => Promise<void>;
}
export function galleryTitle(kind: GalleryIntent["kind"]) {
	return t(
		kind === "avatar"
			? "design.cardAvatars"
			: kind === "theme"
				? "design.cardThemes"
				: "design.motionList",
	);
}
export function GalleryButton(props: GalleryIntent) {
	const [open, setOpen] = useState(false);
	const opener = useRef<HTMLButtonElement>(null);
	const dialog = useRef<HTMLDialogElement | null>(null);
	const close = () => {
		dialog.current?.close();
		setOpen(false);
		opener.current?.focus({ preventScroll: true });
	};
	return (
		<>
			<button data-track-id="web.gallery-button.open"
				type="button"
				ref={opener}
				className="catalog-trigger"
				data-testid={"browse-" + props.kind}
				aria-haspopup="dialog"
				onClick={() => setOpen(true)}
			>
				<ShellIcon
					name={
						props.kind === "avatar"
							? "spark"
							: props.kind === "theme"
								? "card"
								: "apps"
					}
					size={18}
				/>
				{props.kind === "backdrop"
					? t("design.motion")
					: galleryTitle(props.kind)}
			</button>
			{open &&
				createPortal(
					<dialog
						className="catalog-sheet"
						data-testid="catalog-sheet"
						aria-label={galleryTitle(props.kind)}
						ref={(node) => {
							dialog.current = node;
							if (node && !node.open) node.showModal();
						}}
						onCancel={(e) => {
							e.preventDefault();
							close();
						}}
					>
						<Suspense
							fallback={
								<button data-track-id="web.gallery-button.close" type="button" onClick={close}>
									{t("settings.previous")}
								</button>
							}
						>
							<Discover intent={props} onReturn={close} />
						</Suspense>
					</dialog>,
					document.body,
				)}
		</>
	);
}

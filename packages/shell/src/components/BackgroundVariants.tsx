import { findBackgroundVariants } from "../lib/background-variants";
import { t } from "../lib/i18n";
import { WEB_BACKGROUND_ASSETS } from "../lib/web-runtime/web-assets";
import "./BackgroundVariants.css";

type Props = {
	active: string;
	paths: readonly string[];
	busy: boolean;
	onSelect: (path: string) => void;
};

export function BackgroundVariants({ active, paths, busy, onSelect }: Props) {
	const pair = findBackgroundVariants(active, paths, WEB_BACKGROUND_ASSETS);
	if (!pair) return null;
	const selected = active.endsWith(".mp4") ? "video" : "image";
	return (
		<div className="settings-background-variants" role="group"
			aria-busy={busy} aria-label={t("settings.background")}>
			{(["image", "video"] as const).map((kind) => (
				<button
					type="button" key={kind} disabled={busy}
					data-testid={"background-variant-" + kind}
					aria-pressed={selected === kind}
					onClick={() => { if (kind !== selected) onSelect(pair[kind]); }}
				>
					<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none"
						stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
						<rect x="2.6" y="4" width="18.8" height="16" rx="4" />
						{kind === "image" ? (
							<><circle cx="8" cy="9" r="1.5" /><path d="m4 18 4-4 2.5 2.5 5-6 5.5 6" /></>
						) : <path d="M10 8.5 15.5 12 10 15.5Z" fill="currentColor" />}
					</svg>
					{kind === "video" ? t("webBackground.variantMotion") : t("webBackground.variantStill")}
				</button>
			))}
		</div>
	);
}

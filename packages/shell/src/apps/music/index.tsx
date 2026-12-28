import { appRegistry } from "../../lib/app-registry";
import { t } from "../../lib/i18n";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { usesWebAgentCore } from "../../lib/web-runtime/web-assets";
import { setMusicHost } from "./music-host";
import "./music.css";

// The app owns the workspace. BgmPlayer remains mounted once in the shell
// so opening another app never creates a second queue or stops playback.
export function MusicWorkspace() {
	return (
		<section
			className="music-workspace"
			ref={setMusicHost}
			data-testid="music-app"
			aria-label={t("webHome.musicLabel")}
		/>
	);
}

export function registerMusicApp(): void {
	if (!usesWebAgentCore() || isKioskDemo() || appRegistry.get("music")) return;
	appRegistry.register({
		id: "music",
		builtIn: true,
		source: "code",
		center: MusicWorkspace,
		get name() {
			return t("webHome.musicLabel");
		},
		iconSvg:
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V6l12-3v12M9 10l12-3"/><ellipse cx="6" cy="18" rx="3" ry="2.5"/><ellipse cx="18" cy="15" rx="3" ry="2.5"/></svg>',
		keepAlive: true,
		deferMountUntilActive: true,
	});
}

registerMusicApp();

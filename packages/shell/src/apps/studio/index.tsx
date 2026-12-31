import { usesWebAgentCore } from "../../lib/web-runtime/web-assets";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { Suspense, lazy } from "react";
import {
	type AppCenterProps,
	type AppDescriptor,
	appRegistry,
} from "../../lib/app-registry";
import { loadConfig } from "../../lib/config";
import { setActiveStudioVoiceRefDraft } from "../../lib/voice/zero-shot-clone-router";
import { useAppStore } from "../../stores/app";

export const STUDIO_APP_ID = "land.naia.studio";

const Discover = lazy(() => import("../discover/Discover"));
const LazyStudioApp = lazy(() =>
	import("../../components/StudioApp").then((m) => ({ default: m.StudioApp })),
);

function StudioCenterArea(_props: AppCenterProps) {
	const locale =
		typeof document !== "undefined" && document.documentElement?.lang
			? document.documentElement.lang
			: "ko";
	const fallbackVoice = loadConfig()?.voice || undefined;

	const studio = (
		<Suspense fallback={null}>
			<LazyStudioApp
				locale={locale}
				fallbackVoice={fallbackVoice}
				onVoiceRefDraftChange={(draft) => {
					setActiveStudioVoiceRefDraft(draft);
				}}
			/>
		</Suspense>
	);
	if (!usesWebAgentCore() || isKioskDemo()) return studio;
	return <Suspense fallback={null}><Discover>{studio}</Discover></Suspense>;
}

export const NAIA_STUDIO_DESCRIPTOR: AppDescriptor = {
	id: STUDIO_APP_ID,
	name: "Avatars & Themes",
	names: {
		ko: "아바타 & 테마",
		en: "Avatars & Themes",
	},
	descriptions: {
		ko: "아바타 & 테마에서 만든 아바타(.nva)를 셸에서 바로 적용합니다.",
		en: "Apply an .nva avatar created in Avatars & Themes inside Naia Shell.",
	},
	iconSvg: '<svg xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.7"><circle cx="11" cy="8" r="4"/><path d="M3 21v-2a8 6 0 0 1 16 0v2M19 2v6m-3-3h6"/></svg>',
	source: "code",
	keepAlive: true,
	deferMountUntilActive: true,
	center: StudioCenterArea,
	tools: [],
};

export function ensureBuiltinStudioAppRegistered(): AppDescriptor {
	const existing = appRegistry.get(STUDIO_APP_ID);
	if (
		existing &&
		typeof existing.center === "function" &&
		!existing.htmlEntry
	) {
		return existing;
	}
	appRegistry.register(NAIA_STUDIO_DESCRIPTOR);
	useAppStore.getState().bumpAppListVersion();
	return NAIA_STUDIO_DESCRIPTOR;
}

export function syncStudioAppRegistration(): void {
	if (appRegistry.get(STUDIO_APP_ID)) return;
	appRegistry.register(NAIA_STUDIO_DESCRIPTOR);
	useAppStore.getState().bumpAppListVersion();
}

syncStudioAppRegistration();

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

const LazyStudioApp = lazy(() =>
	import("../../components/StudioApp").then((m) => ({ default: m.StudioApp })),
);

function StudioCenterArea(_props: AppCenterProps) {
	const locale =
		typeof document !== "undefined" && document.documentElement?.lang
			? document.documentElement.lang
			: "ko";
	const fallbackVoice = loadConfig()?.voice || undefined;

	return (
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
}

export const NAIA_STUDIO_DESCRIPTOR: AppDescriptor = {
	id: STUDIO_APP_ID,
	name: "Naia Studio",
	names: {
		ko: "나이아 스튜디오",
		en: "Naia Studio",
	},
	descriptions: {
		ko: "나이아 셸 내부에서 스튜디오를 열어 아바타(.nva)를 만들고 1클릭으로 즉시 적용합니다.",
		en: "Open Naia Studio inside Naia Shell to create and apply .nva avatars with one click.",
	},
	icon: "🎬",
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

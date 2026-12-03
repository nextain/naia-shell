import { StudioApp } from "../../components/StudioApp";
import {
	type AppCenterProps,
	type AppDescriptor,
	appRegistry,
} from "../../lib/app-registry";
import { resolveStudioEnvironmentFromOrigin } from "../../lib/studio-embedded-apply";
import { useAppStore } from "../../stores/app";

export const STUDIO_APP_ID = "land.naia.studio";

function StudioCenterArea(_props: AppCenterProps) {
	const environment =
		typeof window !== "undefined" && window.location?.origin
			? resolveStudioEnvironmentFromOrigin(window.location.origin)
			: "production";
	const locale =
		typeof document !== "undefined" && document.documentElement?.lang
			? document.documentElement.lang
			: "ko";

	return <StudioApp environment={environment} locale={locale} />;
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

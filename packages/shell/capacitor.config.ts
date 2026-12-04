/**
 * Capacitor Android configuration for naia-shell (`dist-web` wrapper).
 *
 * Intentionally declares a structural `CapacitorConfig` interface instead of
 * importing `@capacitor/cli` so `packages/shell/package.json` and
 * `pnpm-lock.yaml` stay free of heavy native mobile dependencies.
 */

export interface CapacitorConfig {
	appId: string;
	appName: string;
	webDir: string;
	server?: {
		androidScheme?: "http" | "https";
		allowNavigation?: string[];
	};
	android?: {
		allowMixedContent?: boolean;
	};
}

export const capacitorConfig: CapacitorConfig = {
	appId: "land.naia.app",
	appName: "Naia",
	webDir: "dist-web",
	server: {
		androidScheme: "https",
		allowNavigation: [
			"www.naia.land",
			"dev.naia.land",
			"api.naia.land",
			"api-dev.naia.land",
		],
	},
	android: {
		allowMixedContent: false,
	},
};

export default capacitorConfig;

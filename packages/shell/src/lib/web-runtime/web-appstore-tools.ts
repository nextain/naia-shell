import {
	STAGE1_HOSTED_MINI_APPS,
	type StoreProductSummary,
	isValidStoreAppId,
	localizeStoreProduct,
	normalizeCanonicalWebAppId,
} from "../app-catalog";
import { loadInstalledApps, removeInstalledApp } from "../app-loader";
import { type AppDescriptor, appRegistry } from "../app-registry";
import {
	type PlatformAppStoreAdapter,
	getPlatformAppStoreAdapter,
} from "../app-store-adapter";
import { NAIA_WEB_BASE_URL } from "../config";
import { getLocale } from "../i18n";
import { Logger } from "../logger";
import { useAppStore } from "../../stores/app";

export const APPSTORE_TOOL_NAMES = [
	"skill_appstore_list",
	"skill_appstore_open",
	"skill_appstore_install",
	"skill_appstore_uninstall",
] as const;

export type AppStoreToolName = (typeof APPSTORE_TOOL_NAMES)[number];

export const APPSTORE_WRITE_TOOL_NAMES = new Set<string>([
	"skill_appstore_install",
	"skill_appstore_uninstall",
]);

export interface AppStoreToolDeps {
	adapter?: PlatformAppStoreAdapter;
	locale?: string;
	registry?: Pick<typeof appRegistry, "get" | "list">;
	getActiveApp?: () => string | null;
	setActiveApp?: (appId: string | null) => void;
	loadInstalled?: () => Promise<void>;
	removeInstalled?: (appId: string) => Promise<void>;
}

export interface AppStoreToolResult {
	output: string;
	isError?: boolean;
}

function fallbackStage1Catalog(): StoreProductSummary[] {
	return STAGE1_HOSTED_MINI_APPS.map((spec) => ({
		appId: spec.appId,
		version: spec.version,
		priceCredits: spec.defaultPriceCredits,
		manifest: spec.manifest,
	}));
}

function resolveStoreUrl(locale: string): string {
	return `${NAIA_WEB_BASE_URL.replace(/\/$/u, "")}/${locale}/apps`;
}

function resolveCanonicalAppIdArg(args: Record<string, unknown>): string | null {
	const raw =
		typeof args.appId === "string"
			? args.appId
			: typeof args.app_id === "string"
				? args.app_id
				: typeof args.id === "string"
					? args.id
					: "";
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const canonical = normalizeCanonicalWebAppId(trimmed);
	return isValidStoreAppId(canonical) ? canonical : null;
}

export async function executeAppStoreTool(
	tool: string,
	args: Record<string, unknown>,
	deps: AppStoreToolDeps = {},
): Promise<AppStoreToolResult> {
	const adapter = deps.adapter ?? getPlatformAppStoreAdapter();
	const locale = deps.locale ?? getLocale();
	const registry = deps.registry ?? appRegistry;
	const getActiveApp =
		deps.getActiveApp ?? (() => useAppStore.getState().activeApp);
	const setActiveApp =
		deps.setActiveApp ?? ((id) => useAppStore.getState().setActiveApp(id));
	const loadInstalled = deps.loadInstalled ?? loadInstalledApps;
	const removeInstalled = deps.removeInstalled ?? removeInstalledApp;
	const storeUrl = resolveStoreUrl(locale);

	switch (tool) {
		case "skill_appstore_list": {
			let catalog: StoreProductSummary[];
			let source: "live" | "fallback" = "live";
			let catalogError: string | undefined;
			try {
				catalog = await adapter.listCatalog();
			} catch (err) {
				source = "fallback";
				catalogError = err instanceof Error ? err.message : String(err);
				Logger.warn("WebAppStoreTools", "listCatalog failed, falling back to Stage-1 catalog", {
					error: catalogError,
				});
				catalog = fallbackStage1Catalog();
			}
			const installedOnly = args.installedOnly === true;
			const query =
				typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
			const activeApp = getActiveApp();

			const seen = new Set<string>();
			const items = catalog.map((product) => {
				seen.add(product.appId);
				const localized = localizeStoreProduct(product, locale);
				const installed = Boolean(registry.get(product.appId));
				return {
					appId: product.appId,
					name: localized.title,
					description: localized.description,
					version: product.version,
					priceCredits: product.priceCredits,
					installed,
					active: activeApp === product.appId,
				};
			});

			// Include any installed non-built-in apps registered in appRegistry even if absent from remote catalog.
			for (const desc of registry.list() as AppDescriptor[]) {
				if (desc.source !== "installed" || seen.has(desc.id)) continue;
				seen.add(desc.id);
				items.push({
					appId: desc.id,
					name: desc.names?.[locale] ?? desc.name,
					description: desc.descriptions?.[locale] ?? "",
					version: "installed",
					priceCredits: 0,
					installed: true,
					active: activeApp === desc.id,
				});
			}

			const filtered = items.filter((item) => {
				if (installedOnly && !item.installed) return false;
				if (!query) return true;
				return (
					item.appId.toLowerCase().includes(query) ||
					item.name.toLowerCase().includes(query) ||
					item.description.toLowerCase().includes(query)
				);
			});

			const installedCount = items.filter((item) => item.installed).length;
			return {
				output: JSON.stringify({
					storeUrl,
					source,
					...(catalogError ? { catalogError } : {}),
					totalCount: items.length,
					installedCount,
					apps: filtered,
				}),
				isError: false,
			};
		}

		case "skill_appstore_open": {
			const hasIdArg =
				typeof args.appId === "string" ||
				typeof args.app_id === "string" ||
				typeof args.id === "string";
			if (!hasIdArg) {
				await adapter.openStoreSurface(storeUrl);
				return {
					output: JSON.stringify({ opened: true, target: "store", storeUrl }),
					isError: false,
				};
			}
			const appId = resolveCanonicalAppIdArg(args);
			if (!appId) {
				return {
					output: JSON.stringify({
						opened: false,
						error: "invalid_app_id",
					}),
					isError: true,
				};
			}
			if (!registry.get(appId)) {
				return {
					output: JSON.stringify({
						opened: false,
						error: "app_not_installed",
						appId,
					}),
					isError: true,
				};
			}
			setActiveApp(appId);
			return {
				output: JSON.stringify({ opened: true, target: "app", appId }),
				isError: false,
			};
		}

		case "skill_appstore_install": {
			const appId = resolveCanonicalAppIdArg(args);
			if (!appId) {
				return {
					output: JSON.stringify({
						installed: false,
						error: "invalid_app_id",
					}),
					isError: true,
				};
			}
			await adapter.installApp(appId, { purchaseIfNeeded: false });
			await loadInstalled();
			return {
				output: JSON.stringify({
					installed: Boolean(registry.get(appId)),
					appId,
				}),
				isError: false,
			};
		}

		case "skill_appstore_uninstall": {
			const appId = resolveCanonicalAppIdArg(args);
			if (!appId) {
				return {
					output: JSON.stringify({
						uninstalled: false,
						error: "invalid_app_id",
					}),
					isError: true,
				};
			}
			await removeInstalled(appId);
			return {
				output: JSON.stringify({
					uninstalled: !registry.get(appId),
					appId,
				}),
				isError: false,
			};
		}

		default:
			return {
				output: JSON.stringify({ error: `unknown_appstore_tool:${tool}` }),
				isError: true,
			};
	}
}

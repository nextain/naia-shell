import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { getAdkPath, writeNaiaConfigAtPath } from "../lib/adk-store";
import {
	sendAuthUpdate,
	sendCredsUpdate,
	sendNotifyConfig,
} from "../lib/chat-service";
import {
	type AppConfig,
	LAB_GATEWAY_URL,
	loadConfig,
	loadConfigWithSecrets,
	saveConfig,
} from "../lib/config";
import {
	fetchNaiaModelMetadata,
	gatewayServedModelIds,
	RETIRED_NEXTAIN_MODEL_IDS,
	shouldMigrateNextainModel,
} from "../lib/llm/registry";
import { LEGACY_TERRA_MODEL_ID } from "../lib/llm/model-defaults";
import { Logger } from "../lib/logger";
import { isWebMode } from "../lib/web-runtime/web-assets";

let startupAuthReadyNotified = false;

/**
 * A structured main role is the canonical persisted selection.
 * Gateway models are loaded dynamically and may not exist in the
 * static registry when startup migration runs.
 */
function hasExplicitStructuredMainModel(
	config: AppConfig | null | undefined,
): boolean {
	const structuredMain = config?.llmRoles?.main;
	return Boolean(
		structuredMain &&
			!structuredMain.inherit &&
			structuredMain.provider &&
			structuredMain.model,
	);
}

function notifyNaiaAuthReady(source: "startup" | "auth-complete"): void {
	if (source === "startup") {
		if (startupAuthReadyNotified) return;
		startupAuthReadyNotified = true;
	}
	window.dispatchEvent(
		new CustomEvent("naia_auth_ready", { detail: { source } }),
	);
}

export function useAgentAuthSync(
	showAdkSetup: boolean,
	showOnboarding: boolean,
	configHydrated: boolean,
): void {
	useEffect(() => {
		if (showAdkSetup || showOnboarding || !configHydrated) return;
		const preMigrate = loadConfig();
		// Only a recorded automatic default may be migrated; an unmarked legacy
		// or structured choice has no reliable provenance and must be preserved.
		const allowMigration = preMigrate?.webAutoDefaultModel === true;
		const main = preMigrate?.llmRoles?.main;
		// A retired id is always migrated: the gateway rejects it, so the user's
		// explicit choice (webAutoDefaultModel=false / structured main) is already broken.
		const mainRetired = Boolean(
			main && !main.inherit && main.provider === "nextain" &&
				typeof main.model === "string" && RETIRED_NEXTAIN_MODEL_IDS.has(main.model),
		);
		const flatRetired =
			preMigrate?.provider === "nextain" &&
			RETIRED_NEXTAIN_MODEL_IDS.has(preMigrate.model);
		let migration: Promise<void> = Promise.resolve();
		if (
			main &&
			!main.inherit &&
			main.provider === "nextain" &&
			((allowMigration && main.model === LEGACY_TERRA_MODEL_ID) || mainRetired)
		) {
			const sourceModel = main.model;
			migration = (async () => {
				const sourceAdkPath = getAdkPath();
				const metadata = await fetchNaiaModelMetadata(LAB_GATEWAY_URL).catch(
					() => null,
				);
				const current = loadConfig();
				const role = current?.llmRoles?.main;
				if (
					getAdkPath() !== sourceAdkPath ||
					!current ||
					(isWebMode() && current.webAutoDefaultModel !== true && !mainRetired) ||
					role?.provider !== "nextain" ||
					!role.model ||
					role.model !== sourceModel
				)
					return;
				const decision = shouldMigrateNextainModel(
					"nextain",
					role.model,
					gatewayServedModelIds(metadata),
				);
				if (decision.migrate) {
					const next = {
						...current,
						model: decision.to,
						llmRoles: {
							...current.llmRoles,
							main: { ...role, model: decision.to },
						},
					};
					if (isWebMode()) await writeNaiaConfigAtPath(next as unknown as Record<string, unknown>, sourceAdkPath);
					saveConfig(next);
				}
			})();
		}
		if (preMigrate && (allowMigration || flatRetired)) {
			const decision = hasExplicitStructuredMainModel(preMigrate)
				? { migrate: false as const }
				: shouldMigrateNextainModel(preMigrate.provider, preMigrate.model);
			if (decision.migrate) {
				Logger.warn("App", "#248 model migration", {
					from: preMigrate.model,
					to: decision.to,
				});
				saveConfig({ ...preMigrate, model: decision.to });
			} else if (decision.needsCatalog) {
				migration = (async () => {
					const sourceAdkPath = getAdkPath();
					// A failed or thrown catalog fetch is "unknown": keep the choice.
					const metadata = await fetchNaiaModelMetadata(LAB_GATEWAY_URL).catch(
						() => null,
					);
					if (getAdkPath() !== sourceAdkPath) return;
					const current = loadConfig();
					if (
						!current ||
						(isWebMode() && current.webAutoDefaultModel !== true && !flatRetired) ||
						current.provider !== preMigrate.provider ||
						current.model !== preMigrate.model ||
						hasExplicitStructuredMainModel(current)
					) {
						return;
					}
					const deferredDecision = shouldMigrateNextainModel(
						current.provider,
						current.model,
						gatewayServedModelIds(metadata),
					);
					if (deferredDecision.migrate) {
						Logger.warn("App", "#248 model migration", {
							from: current.model,
							to: deferredDecision.to,
						});
						const next = { ...current, model: deferredDecision.to };
						if (isWebMode()) await writeNaiaConfigAtPath(next as unknown as Record<string, unknown>, sourceAdkPath);
						saveConfig(next);
					}
				})();
			}
		}

		let active = true;
		let lastSyncedNaiaKey: string | null = null;
		async function pushAuthKey(
			naiaKey: string,
			sourceAdkPath: string | null,
		): Promise<void> {
			const trimmed = naiaKey.trim();
			if (!trimmed || trimmed === lastSyncedNaiaKey) return;
			lastSyncedNaiaKey = trimmed;
			await invoke("store_startup_message", {
				adkPath: sourceAdkPath,
				message: JSON.stringify({
					type: "auth_update",
					naiaKey: trimmed,
				}),
			}).catch(() => {});
			if (active)
				await sendAuthUpdate(trimmed, sourceAdkPath).catch(() => {});
		}

		async function initAuth() {
			try {
				await migration;
			} catch (error) {
				Logger.warn("App", "model migration failed", { error: String(error) });
			}
			if (!active) return;
			// Capture the selected ADK before the first await.  A switch while the
			// config/secret load is pending must not label A's snapshot as B.
			const sourceAdkPath = getAdkPath();
			let cfg: Awaited<ReturnType<typeof loadConfigWithSecrets>>;
			try {
				cfg = await loadConfigWithSecrets();
			} catch (error) {
				Logger.warn("App", "initAuth config restore failed", {
					error: String(error),
				});
				return;
			}
			if (!cfg || !active) return;
			if (getAdkPath() !== sourceAdkPath) {
				Logger.warn("App", "initAuth ADK changed during config restore", {
					sourceAdkPath,
					currentAdkPath: getAdkPath(),
				});
				return;
			}

			if (cfg.naiaKey) {
				await pushAuthKey(cfg.naiaKey, sourceAdkPath);
				if (active) notifyNaiaAuthReady("startup");
			}
			if (!active) return;

			const notifyPayload = {
				slackWebhookUrl: cfg.slackWebhookUrl,
				googleChatWebhookUrl: cfg.googleChatWebhookUrl,
			};
			await invoke("store_startup_message", {
				adkPath: sourceAdkPath,
				message: JSON.stringify({ type: "notify_config", ...notifyPayload }),
			}).catch(() => {});
			if (active)
				await sendNotifyConfig(notifyPayload, sourceAdkPath).catch(() => {});
			if (!active) return;

			const credsPayload = {
				keys:
					cfg.apiKey && cfg.provider && cfg.provider !== "nextain"
						? { [cfg.provider]: cfg.apiKey }
						: {},
				ttsKeys: {},
				...(cfg.gatewayToken !== undefined && {
					gatewayToken: cfg.gatewayToken,
				}),
			};
			await invoke("store_startup_message", {
				adkPath: sourceAdkPath,
				message: JSON.stringify({ type: "creds_update", ...credsPayload }),
			}).catch(() => {});
			if (active)
				await sendCredsUpdate(credsPayload, sourceAdkPath).catch(() => {});
		}

		const handleWebAuthChanged = () => {
			if (!active) return;
			void (async () => {
				const sourceAdkPath = getAdkPath();
				const storedWebKey =
					typeof localStorage !== "undefined"
						? localStorage.getItem("naia-remote-key")?.trim()
						: undefined;
				let nextKey = storedWebKey || "";
				if (!nextKey) {
					try {
						const latestCfg = await loadConfigWithSecrets();
						if (!active || getAdkPath() !== sourceAdkPath) return;
						nextKey = latestCfg?.naiaKey?.trim() ?? "";
					} catch (error) {
						Logger.warn("App", "web auth sync config restore failed", {
							error: String(error),
						});
						return;
					}
				}
				if (!active || getAdkPath() !== sourceAdkPath) return;
				if (!nextKey) {
					lastSyncedNaiaKey = null;
					return;
				}
				await pushAuthKey(nextKey, sourceAdkPath);
			})();
		};

		const subscribeWebAuth = isWebMode() && typeof window !== "undefined";
		if (subscribeWebAuth) {
			window.addEventListener("naia-web-auth-changed", handleWebAuthChanged);
			window.addEventListener("naia_auth_ready", handleWebAuthChanged);
		}

		void initAuth();
		return () => {
			active = false;
			if (subscribeWebAuth) {
				window.removeEventListener(
					"naia-web-auth-changed",
					handleWebAuthChanged,
				);
				window.removeEventListener("naia_auth_ready", handleWebAuthChanged);
			}
		};
	}, [showAdkSetup, showOnboarding, configHydrated]);
}

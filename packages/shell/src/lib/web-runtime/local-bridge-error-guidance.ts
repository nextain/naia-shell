import { t } from "../i18n";

/** Localized guidance for bridge error codes; null keeps the raw bridge message. */
export function localBridgeErrorGuidance(
	code: string,
	params: { adapter?: string } = {},
): string | null {
	const adapter = params.adapter ?? "";
	switch (code) {
		case "adapter_auth_required":
			return t("localBridge.guidance.adapterAuthRequired", { adapter });
		case "adapter_unavailable":
			return t("localBridge.guidance.adapterUnavailable", { adapter });
		case "workspace_not_configured":
			return t("localBridge.guidance.workspaceNotConfigured");
		case "invalid_cwd":
			return t("localBridge.guidance.invalidCwd");
		case "turn_timeout":
			return t("localBridge.guidance.turnTimeout", { adapter });
		default:
			return null;
	}
}

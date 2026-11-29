/**
 * Single Source of Truth (SSOT) for user-facing agent runtime branding
 * across Vivari session monitor, terminal CLI output, and workspace panels.
 */
export const AGENT_RUNTIME_NAME = "naia-agent" as const;
export const AGENT_RUNTIME_KIND = "naia-agent" as const;
export const AGENT_RUNTIME_SHELL_KIND = "vivari-shell" as const;
export const AGENT_RUNTIME_DEFAULT_SESSION_ID = "naia-agent-main" as const;

export function formatAgentRuntimeEmptyEvents(): string {
	return `No ${AGENT_RUNTIME_NAME} runtime events yet.`;
}

export function formatAgentRuntimeSessionKind(kind: string): string {
	return kind === AGENT_RUNTIME_SHELL_KIND ? "shell" : kind;
}

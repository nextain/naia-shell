import {
	CliAdapterRegistry,
	createBuiltinCliPresets,
} from "../src/adapter-registry.js";

/**
 * Generic text-runner adapter for prose-echo regression turns.
 *
 * A builtin `claude` preset copy with `outputFormat: "text"`, so `runChatTurn`
 * attaches no jsonl parser and raw stdout reaches the client unchanged (the
 * generic runner passthrough contract). Invocation shape (`-p
 * --output-format stream-json --verbose`, `--dangerously-skip-permissions`,
 * `--resume`, `--mcp-config`), text stdin, `command: "claude"` (win32 binary
 * fallback detection) and session-id extraction are identical to `claude`, so
 * moved turns keep asserting the exact same argv/stdin/session content.
 */
export const TEXT_RUNNER_ADAPTER_ID = "text-runner";

export function createRegistryWithTextRunner(): CliAdapterRegistry {
	const registry = new CliAdapterRegistry();
	const claude = createBuiltinCliPresets().find((preset) => preset.id === "claude");
	if (!claude) throw new Error("builtin claude preset missing");
	registry.register({ ...claude, id: TEXT_RUNNER_ADAPTER_ID, outputFormat: "text" });
	return registry;
}

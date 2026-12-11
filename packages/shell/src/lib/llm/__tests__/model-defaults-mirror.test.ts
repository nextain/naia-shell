/**
 * Mirror-translate defaults resolve from the central TS data file
 * (no hardcoded model ids in scripts/). No LLM CLI is invoked here:
 * spawnFn is injected and only its arguments are inspected.
 */
import { describe, expect, it } from "vitest";
// @ts-ignore: repo script without type declarations (resolved at runtime)
import { resolveMirrorDefaultModel, translateViaLightCLI } from "../../../../../../scripts/mirror-translate.mjs";

describe("mirror-translate model defaults", () => {
	it("uses the living gemini default from the central data file", () => {
		// gemini-3.1-flash-lite is retired (RETIRED_NEXTAIN_MODEL_IDS).
		expect(resolveMirrorDefaultModel("gemini", {})).toBe(
			"gemini-3.5-flash-lite",
		);
	});

	it("keeps the haiku fallback for claude/codex", () => {
		expect(resolveMirrorDefaultModel("claude", {})).toBe("haiku");
		expect(resolveMirrorDefaultModel("codex", {})).toBe("haiku");
	});

	it("lets MIRROR_SUB_MODEL win over defaults", () => {
		expect(
			resolveMirrorDefaultModel("gemini", { MIRROR_SUB_MODEL: "custom-lite" }),
		).toBe("custom-lite");
	});

	it("wires the resolved default into the CLI invocation", () => {
		const calls: Array<{ cli: string; args: string[] }> = [];
		const spawnFn = (cli: string, args: string[], _opts: unknown) => {
			calls.push({ cli, args });
			return { status: 0, stdout: "ok 번역 결과 ".repeat(10), stderr: "" };
		};
		const out = translateViaLightCLI(
			"원문 컨텍스트 ".repeat(20),
			spawnFn as never,
		);
		expect(out).toContain("ok 번역 결과");
		expect(calls).toHaveLength(1);
		expect(calls[0].cli).toBe("claude");
		expect(calls[0].args).toContain("haiku");
	});
});

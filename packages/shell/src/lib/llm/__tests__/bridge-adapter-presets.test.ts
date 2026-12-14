import { describe, expect, it } from "vitest";
import { ADAPTER_MODEL_PRESETS } from "../model-defaults";

describe("local bridge adapter presets", () => {
  it("uses OpenCode defaults without passing a model and exposes custom input even with empty presets", () => {
    expect(ADAPTER_MODEL_PRESETS.opencode?.[0]).toEqual({ value: "", label: "OpenCode 기본 설정 이용" });
    expect((ADAPTER_MODEL_PRESETS.opencode ?? []).some((preset) => preset.value === "__custom__")).toBe(false);
  });
  it("has no retired Gemini CLI adapter preset", () => {
    expect(ADAPTER_MODEL_PRESETS.gemini).toBeUndefined();
  });
});

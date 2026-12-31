import { describe, expect, it } from "vitest";
import { ADAPTER_MODEL_PLACEHOLDERS, ADAPTER_MODEL_PRESETS } from "../model-defaults";

describe("local bridge adapter presets", () => {
  it("uses OpenCode defaults without passing a model and exposes custom input even with empty presets", () => {
    expect(ADAPTER_MODEL_PRESETS.opencode?.[0]).toEqual({ value: "", label: "OpenCode 기본 설정 이용" });
    expect((ADAPTER_MODEL_PRESETS.opencode ?? []).some((preset) => preset.value === "__custom__")).toBe(false);
  });
  it("offers Grok and Muse presets with an automatic default first", () => {
    expect(ADAPTER_MODEL_PRESETS.grok).toEqual([
      { value: "", label: "기본 모델 (자동)" },
      { value: "grok-4.6", label: "Grok 4.6" },
    ]);
    expect(ADAPTER_MODEL_PRESETS.muse).toEqual([
      { value: "", label: "기본 모델 (자동)" },
      { value: "muse-ember-1.1", label: "Muse Ember 1.1" },
      { value: "muse-ember-1.0", label: "Muse Ember 1.0" },
      { value: "muse-spark-1.3", label: "Muse Spark 1.3" },
      { value: "muse-spark-1.2", label: "Muse Spark 1.2" },
    ]);
    expect(ADAPTER_MODEL_PLACEHOLDERS.grok).toContain("grok-4.6");
    expect(ADAPTER_MODEL_PLACEHOLDERS.muse).toContain("muse-ember-1.1");
  });
  it("has no retired Gemini CLI adapter preset", () => {
    expect(ADAPTER_MODEL_PRESETS.gemini).toBeUndefined();
  });
});

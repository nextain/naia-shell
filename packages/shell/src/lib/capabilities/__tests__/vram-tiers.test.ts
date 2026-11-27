import { describe, expect, it } from "vitest";
import {
	VRAM_TIERS,
	type VramTierId,
	capabilityVramCostGb,
	fitLocalCapabilitiesToVram,
	normalizeLocal8gFocus,
	normalizeTierId,
	normalizeTierSetting,
	resolveActiveTier,
	resolveLocalCapabilities,
	selectVramTier,
	tierFitsBoth,
	tierProvidedCapabilities,
} from "../vram-tiers";

describe("selectVramTier (2026-07-08 monotonic tiers)", () => {
	it("returns null below the lowest tier (external/cloud only)", () => {
		expect(selectVramTier(4)).toBeNull();
		expect(selectVramTier(0)).toBeNull();
	});

	// 2026-07-15 재계약: auto/추천은 **검증된(hidden 아님) 티어만** 고른다 — 미검증 티어를
	// 자동으로 고르면 프로파일 의도를 배반(실증: 16GB auto 가 숨긴 12g 를 골라 NVA 를 심음).
	it("6GB auto selects voice-only and 8GB+ selects the validated expression profile", () => {
		expect(selectVramTier(6)?.id).toBe("windows-voice-6g");
		expect(selectVramTier(8)?.id).toBe("windows-voice-6g");
		expect(selectVramTier(12)?.id).toBe("windows-voice-6g");
	});

	it("8GB+ auto stays on the external-LLM Windows TRT profile", () => {
		expect(selectVramTier(16)?.id).toBe("windows-voice-6g");
		expect(selectVramTier(24)?.id).toBe("windows-voice-6g");
		expect(selectVramTier(48)?.id).toBe("windows-voice-6g");
	});

	it("local-llm-voice-16g remains hidden legacy data and normalizes away", () => {
		// 아바타 GPU 를 음성에 양보하는 가지(branch) 티어: VRM/클라우드 아바타 + 로컬 LLM+TTS.
		const t = VRAM_TIERS.find((x) => x.id === "local-llm-voice-16g");
		expect(t).toBeDefined();
		expect(t?.localCapabilities).toEqual(["llm", "tts"]);
		expect(t?.llm).toBe("own");
		expect(t?.exclusiveLocal).toBeFalsy(); // 동시 구동 (실측 11.4G/16.4G)
		expect(t?.hidden).toBe(true);
		expect(normalizeTierId("local-llm-voice-16g")).toBe("windows-voice-6g");
	});

	it("preserves legacy tier labels and notes for direct readers", () => {
		const tier = VRAM_TIERS.find(({ id }) => id === "avatar-6g");
		expect(tier).toMatchObject({
			label: "6GB — 로컬은 비디오 아바타만 (LLM·음성 = 클라우드)",
			note: "6GB: 로컬 아바타(retired server-side avatar 2.6G)만. LLM·STT·TTS = 클라우드. 로컬 LLM은 8GB부터.",
		});
	});

	it("migrates the retired 8GB Ditto profile to voice-only", () => {
		expect(normalizeTierId("laptop-4060-8g")).toBe("windows-voice-6g");
	});

	it("windows-voice-6g maps to TRT voice only and keeps the 3D avatar", () => {
		const t = VRAM_TIERS.find((x) => x.id === "windows-voice-6g");
		expect(t).toBeDefined();
		expect(t?.llm).toBe("external");
		expect(t?.localCapabilities).toEqual(["tts"]);
		expect(t?.approxLocalVramGb).toBeCloseTo(3.7, 2);
		expect(capabilityVramCostGb("tts", t)).toBeCloseTo(3.7, 2);
		expect(t?.loaderProfile).toBe("windows_trt_6g");
		expect(tierFitsBoth(t ?? null)).toBe(false);
		expect(t?.hidden).toBeFalsy();
	});
});

describe("monotonic local capabilities (avatar → +llm → +voice) — 데이터 계약(auto 무관)", () => {
	// hidden 티어도 데이터/하위호환 로직은 유지된다 — 조회는 find (auto 는 못 고름).
	const byId = (id: string) => VRAM_TIERS.find((x) => x.id === id)!;

	it("6G: avatar local only; LLM + voice = cloud", () => {
		const t = byId("avatar-6g");
		expect(t.llm).toBe("external");
		expect(t.localCapabilities).toEqual(["avatar"]);
		expect(tierFitsBoth(t)).toBe(false);
	});

	it("6G Windows voice profile: TTS local only; LLM external and avatar is Shell VRM", () => {
		const t = byId("windows-voice-6g");
		expect(t.llm).toBe("external");
		expect(resolveLocalCapabilities(t, "both")).toEqual(["tts"]);
		expect(tierFitsBoth(t)).toBe(false);
	});

	it("8G: exclusive tier — llm + avatar candidates; voice = cloud (no tts)", () => {
		const t = byId("local-llm-avatar-8g");
		expect(t.llm).toBe("own"); // ★ brain privacy — LLM can run locally on 8G
		expect(t.exclusiveLocal).toBe(true); // 3-mode focus: llm / avatar / both
		expect(t.localCapabilities).toEqual(["llm", "avatar"]);
		expect(t.localCapabilities).not.toContain("tts");
		expect(tierFitsBoth(t)).toBe(false); // no local voice on 8G
	});

	it("retired 8G Windows profile resolves to voice-only", () => {
		const t = byId("windows-voice-6g");
		expect(t.llm).toBe("external");
		expect(t.localCapabilities).toEqual(["tts"]);
		expect(tierFitsBoth(t)).toBe(false);
		expect(resolveLocalCapabilities(t, "llm")).toEqual(["tts"]);
	});

	it("12G (4070+): adds local voice → LLM + avatar + tts", () => {
		const t = byId("local-voice-12g");
		expect(t.llm).toBe("own");
		expect(t.localCapabilities).toEqual(["llm", "avatar", "tts"]);
		expect(tierFitsBoth(t)).toBe(true);
	});

	it("24G: full local (same caps as 12G; realtime is the added axis)", () => {
		const t = byId("full-realtime-24g");
		expect(t.llm).toBe("own");
		expect(t.localCapabilities).toEqual(["llm", "avatar", "tts"]);
	});

	it("8G focus resolves exclusively — llm / avatar / both", () => {
		const t8 = byId("local-llm-avatar-8g");
		expect(resolveLocalCapabilities(t8, "llm")).toEqual(["llm"]);
		expect(resolveLocalCapabilities(t8, "avatar")).toEqual(["avatar"]);
		expect(resolveLocalCapabilities(t8, "both")).toEqual(["llm", "avatar"]);
		// 미지정 → 기본 "llm"(프라이버시-우선·최안전)
		expect(resolveLocalCapabilities(t8, undefined)).toEqual(["llm"]);
	});

	it("non-exclusive tiers (12G+) ignore focus → all caps", () => {
		const t12 = byId("local-voice-12g");
		expect(resolveLocalCapabilities(t12, "llm")).toEqual([
			"llm",
			"avatar",
			"tts",
		]);
		expect(resolveLocalCapabilities(t12, "avatar")).toEqual([
			"llm",
			"avatar",
			"tts",
		]);
	});

	it("null tier → no local capabilities", () => {
		expect(resolveLocalCapabilities(null, "avatar")).toEqual([]);
		expect(tierFitsBoth(null)).toBe(false);
	});
});

describe("normalizeLocal8gFocus (validator + legacy migration)", () => {
	it("신 값 그대로", () => {
		expect(normalizeLocal8gFocus("llm")).toBe("llm");
		expect(normalizeLocal8gFocus("avatar")).toBe("avatar");
		expect(normalizeLocal8gFocus("both")).toBe("both");
	});
	it("구 축 'voice' → 'avatar' 마이그레이션", () => {
		expect(normalizeLocal8gFocus("voice")).toBe("avatar");
	});
	it("미지/빈값 → 기본 'llm'(프라이버시-우선)", () => {
		expect(normalizeLocal8gFocus(undefined)).toBe("llm");
		expect(normalizeLocal8gFocus(null)).toBe("llm");
		expect(normalizeLocal8gFocus("bogus")).toBe("llm");
	});
});

describe("fitLocalCapabilitiesToVram (VRAM preflight → cloud LLM fallback)", () => {
	it("fits available VRAM → unchanged, no fallback", () => {
		// llm 4.0 + avatar 2.6 = 6.6 ≤ (8 - 1) = 7 → fits
		const r = fitLocalCapabilitiesToVram(["llm", "avatar"], 8, 1.0);
		expect(r.llmFallbackToCloud).toBe(false);
		expect(r.caps).toEqual(["llm", "avatar"]);
		expect(r.requiredGb).toBeCloseTo(6.6, 5);
	});

	it("8G both at PRODUCTION margin(1.5) without NPU override falls back to cloud LLM", () => {
		const r = fitLocalCapabilitiesToVram(["llm", "avatar"], 8, 1.5);
		expect(r.llmFallbackToCloud).toBe(true);
		expect(r.caps).toEqual(["avatar"]);
	});

	it("Windows TRT profile budgets only TTS + avatar", () => {
		const tier = VRAM_TIERS.find((x) => x.id === "windows-voice-6g")!;
		const r = fitLocalCapabilitiesToVram(["tts"], 8, 1.5, tier);
		expect(r.llmFallbackToCloud).toBe(false);
		expect(r.caps).toEqual(["tts"]);
		expect(r.requiredGb).toBeCloseTo(3.7, 2);
	});

	it("tight VRAM → drop LLM to cloud, keep avatar", () => {
		// 6.6 > (6 - 1) = 5 → llm 강등
		const r = fitLocalCapabilitiesToVram(["llm", "avatar"], 6, 1.0);
		expect(r.llmFallbackToCloud).toBe(true);
		expect(r.caps).toEqual(["avatar"]);
	});

	it("no llm in caps → never flags fallback even if over budget", () => {
		const r = fitLocalCapabilitiesToVram(["avatar"], 2, 1.0);
		expect(r.llmFallbackToCloud).toBe(false);
		expect(r.caps).toEqual(["avatar"]);
	});

	it("unknown VRAM (null) → pass through, no probe", () => {
		const r = fitLocalCapabilitiesToVram(["llm", "avatar"], null);
		expect(r.llmFallbackToCloud).toBe(false);
		expect(r.caps).toEqual(["llm", "avatar"]);
		expect(r.availableGb).toBe(Number.POSITIVE_INFINITY);
	});
});

describe("tier capability bridge", () => {
	const byId = (id: string) => VRAM_TIERS.find((x) => x.id === id)!;

	it("8G tier owns the LLM locally (brain privacy)", () => {
		const t = byId("local-llm-avatar-8g");
		expect(t.llm).toBe("own");
		expect(tierProvidedCapabilities(t)).toContain("llm");
	});

	it("12G tier serves avatar + voice locally too", () => {
		const t = byId("local-voice-12g");
		expect(tierProvidedCapabilities(t)).toEqual(["llm", "avatar", "tts"]);
	});
});

describe("resolveActiveTier (config setting × detected VRAM)", () => {
	it("off / undefined → null (safe default, no slot change)", () => {
		expect(resolveActiveTier("off", 24)).toBeNull();
		expect(resolveActiveTier(undefined, 24)).toBeNull();
	});

	it("auto resolves only validated visible tiers", () => {
		// UI 에서 auto 옵션은 제거됨(2026-07-15) — 저장돼 있던 auto 값의 하위호환 해석만 유지.
		expect(resolveActiveTier("auto", 16)?.id).toBe("windows-voice-6g");
		expect(resolveActiveTier("auto", 12)?.id).toBe("windows-voice-6g");
		expect(resolveActiveTier("auto", 8)?.id).toBe("windows-voice-6g");
		expect(resolveActiveTier("auto", 6)?.id).toBe("windows-voice-6g");
		expect(resolveActiveTier("auto", 4)).toBeNull();
		expect(resolveActiveTier("auto", null)).toBeNull(); // VRAM unknown
	});

	it("explicit legacy tiers normalize to the TRT profile and cannot bypass 8GB", () => {
		expect(resolveActiveTier("full-realtime-24g", null)?.id).toBe(
			"windows-voice-6g",
		);
		expect(resolveActiveTier("local-voice-12g", 6)?.id).toBe("windows-voice-6g");
	});

	it("legacy tier ids migrate to new ids (saved config back-compat)", () => {
		const legacy = (id: string) =>
			resolveActiveTier(id as VramTierId, null)?.id;
		expect(legacy("external-llm-6g")).toBeUndefined();
		expect(legacy("avatar-or-voice-8g")).toBe("windows-voice-6g");
		expect(legacy("avatar-voice-12g")).toBe("windows-voice-6g");
		expect(legacy("full-local-24g")).toBe("windows-voice-6g");
	});
});

describe("normalizeTierId / normalizeTierSetting (id ingestion boundary)", () => {
	it("normalizeTierId: 구 id → 신 id, 신 id 그대로, 미지/빈값 → null", () => {
		expect(normalizeTierId("external-llm-6g")).toBeNull();
		expect(normalizeTierId("avatar-or-voice-8g")).toBe("windows-voice-6g");
		expect(normalizeTierId("avatar-voice-12g")).toBe("windows-voice-6g");
		expect(normalizeTierId("full-local-24g")).toBe("windows-voice-6g");
		expect(normalizeTierId("local-llm-avatar-8g")).toBe("windows-voice-6g");
		expect(normalizeTierId("windows-voice-6g")).toBe("windows-voice-6g");
		expect(normalizeTierId("windows-voice-6g")).toBe("windows-voice-6g");
		expect(normalizeTierId("bogus")).toBeNull();
		expect(normalizeTierId(undefined)).toBeNull();
		expect(normalizeTierId(null)).toBeNull();
	});

	it("normalizeTierSetting: auto/off 통과, 구 id → 신 id, 미지 → off", () => {
		expect(normalizeTierSetting("auto")).toBe("auto");
		expect(normalizeTierSetting("off")).toBe("off");
		expect(normalizeTierSetting(undefined)).toBe("off");
		expect(normalizeTierSetting("avatar-or-voice-8g")).toBe("windows-voice-6g");
		expect(normalizeTierSetting("windows-voice-6g")).toBe("windows-voice-6g");
		expect(normalizeTierSetting("windows-voice-6g")).toBe("windows-voice-6g");
		expect(normalizeTierSetting("bogus")).toBe("off");
	});
});

describe("F1 — no real-time claims", () => {
	it("every tier marks realtime as measurement-gated (never asserts RTF)", () => {
		for (const tier of VRAM_TIERS) {
			expect(tier.realtime).toBe("measurement-gated");
		}
	});

	it("tiers are ordered ascending by minVramGb", () => {
		const mins = VRAM_TIERS.map((t) => t.minVramGb);
		expect([...mins].sort((a, b) => a - b)).toEqual(mins);
	});
});

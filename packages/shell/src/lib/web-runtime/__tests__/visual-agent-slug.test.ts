import { describe, expect, it } from "vitest";
import * as slugMod from "../visual-agent-slug";
import {
	DEFAULT_VISUAL_AGENT_SLUG,
	buildVisualAgentPublicUrl,
	isVisualAgentSlug,
	readVisualAgentSlugFromSearch,
} from "../visual-agent-slug";

describe("R39 visual-agent slug", () => {
	it("R39 uses the naia default and origin-aware public address with www.naia.land fallback", () => {
		expect(DEFAULT_VISUAL_AGENT_SLUG).toBe("naia");
		expect(buildVisualAgentPublicUrl(DEFAULT_VISUAL_AGENT_SLUG)).toBe(
			"https://www.naia.land/visual-agent/naia",
		);
		expect(buildVisualAgentPublicUrl("alpha-42")).toBe(
			"https://www.naia.land/visual-agent/alpha-42",
		);
		expect(buildVisualAgentPublicUrl("alpha-42", "https://dev.naia.land/")).toBe(
			"https://dev.naia.land/visual-agent/alpha-42",
		);
	});

	it("R39 accepts only 3–32 lowercase letters, digits and hyphens", () => {
		for (const slug of ["naia", "abc", "alpha-42", "-a-", "z".repeat(32)]) {
			expect(isVisualAgentSlug(slug), slug).toBe(true);
		}
		for (const slug of ["", "ab", "a".repeat(33), "Alpha", "../alpha", "abc\n", "a_b", null]) {
			expect(isVisualAgentSlug(slug), String(slug)).toBe(false);
		}
	});

	it("R39 reads the public route handoff without mistaking private or invalid query parameters", () => {
		expect(readVisualAgentSlugFromSearch("?visualAgent=alpha&x=1")).toBe("alpha");
		expect(readVisualAgentSlugFromSearch("?slug=alpha")).toBeNull();
		expect(readVisualAgentSlugFromSearch("?visualAgent=%2falpha")).toBeNull();
	});

	it("resolves /app/<slug> and /visual-agent/<slug> pathnames without requiring ?visualAgent=", () => {
		const readFromPath = (slugMod as { readVisualAgentSlugFromPath?: (p: string) => string | null })
			.readVisualAgentSlugFromPath;
		const readFromLocation = (slugMod as {
			readVisualAgentSlugFromLocation?: (loc: { pathname?: string; search?: string }) => string | null;
		}).readVisualAgentSlugFromLocation;
		expect(readFromPath?.("/app/naia")).toBe("naia");
		expect(readFromPath?.("/app/alpha-42/")).toBe("alpha-42");
		expect(readFromPath?.("/visual-agent/alpha-42")).toBe("alpha-42");
		expect(readFromPath?.("/app/")).toBeNull();
		expect(readFromPath?.("/app/assets/index.js")).toBeNull();
		expect(readFromLocation?.({ pathname: "/app/naia", search: "" })).toBe("naia");
		expect(readFromLocation?.({ pathname: "/app/", search: "?visualAgent=alpha-42" })).toBe("alpha-42");
	});
});

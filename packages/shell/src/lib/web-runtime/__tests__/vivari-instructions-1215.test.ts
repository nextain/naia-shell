import { describe, expect, it } from "vitest";
import { VIVARI_DEVELOPER_INSTRUCTIONS } from "../vivari-codex-engine";

describe("VIVARI_DEVELOPER_INSTRUCTIONS publish rules 1215", () => {
	it("keeps the Esri tile guidance while adding relative-path and publish rules", () => {
		expect(VIVARI_DEVELOPER_INSTRUCTIONS).toContain("maxNativeZoom: 13");
		expect(VIVARI_DEVELOPER_INSTRUCTIONS).toContain("./sub.html");
		expect(VIVARI_DEVELOPER_INSTRUCTIONS).toContain("index.html");
		expect(VIVARI_DEVELOPER_INSTRUCTIONS).toContain("/workspace/");
		expect(VIVARI_DEVELOPER_INSTRUCTIONS).toContain("skill_ax_page_publish");
		expect(VIVARI_DEVELOPER_INSTRUCTIONS).toContain("vibe.naia.land");
	});
});

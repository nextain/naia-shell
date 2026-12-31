import { describe, expect, it } from "vitest";
import { findBackgroundVariants } from "../background-variants";
import { WEB_BACKGROUND_ASSETS } from "../web-runtime/web-assets";

const still = "/backgrounds/naia-starlight-lake.webp";
const live = "/backgrounds/naia-starlight-lake-live.mp4";
const personal = "work/naia-settings/background/naia-starlight-lake.webp";
const paths = [personal, live, still];

describe("UC-WEB-LAKE-1219 background variants", () => {
	it("keeps the actual catalog path for each direction", () => {
		expect(findBackgroundVariants(still, paths, WEB_BACKGROUND_ASSETS)).toEqual({ image: still, video: live });
		expect(findBackgroundVariants(live, paths, WEB_BACKGROUND_ASSETS)).toEqual({ image: still, video: live });
		expect(findBackgroundVariants("/app" + live, ["/app" + still, "/app" + live], WEB_BACKGROUND_ASSETS))
			.toEqual({ image: "/app" + still, video: "/app" + live });
	});

	it.each(["", personal, "blob:local/test", "https://example.invalid" + still, "/other/" + still])(
		"does not replace non-bundled selections (%s)", (path) => {
			expect(findBackgroundVariants(path, paths, WEB_BACKGROUND_ASSETS)).toBeNull();
		},
	);

	it("does not invent a missing variant or accept an unregistered pair", () => {
		expect(findBackgroundVariants(still, [still], WEB_BACKGROUND_ASSETS)).toBeNull();
		expect(findBackgroundVariants(live, [live, personal], WEB_BACKGROUND_ASSETS)).toBeNull();
		expect(findBackgroundVariants(still, paths, [])).toBeNull();
	});
});

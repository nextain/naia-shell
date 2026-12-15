import { describe, expect, it } from "vitest";
import { VIVARI_DEVELOPER_INSTRUCTIONS } from "../vivari-codex-engine";

describe("vivari map tile default 1215", () => {
	it("directs Leaflet maps to Esri World Street Map with maxNativeZoom 13", () => {
		expect(VIVARI_DEVELOPER_INSTRUCTIONS).toContain(
			"https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
		);
		expect(VIVARI_DEVELOPER_INSTRUCTIONS).toContain("maxNativeZoom: 13");
		expect(VIVARI_DEVELOPER_INSTRUCTIONS).toContain("tile.openstreetmap.org");
		expect(VIVARI_DEVELOPER_INSTRUCTIONS).toContain("cartocdn.com");
	});
});

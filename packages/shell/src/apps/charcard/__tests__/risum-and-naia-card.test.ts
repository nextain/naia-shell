import { describe, expect, it, vi } from "vitest";
import type { NormalizedCharacterCard } from "../card-parser";
import {
	NAIA_CARD_SCHEMA_VERSION,
	normalizeExternalCardJson,
	normalizeFromCharacterCard,
	normalizeFromRisumModule,
} from "../naia-card-schema";
import {
	MAX_RISUM_ASSETS,
	MAX_RISUM_FILE_BYTES,
	MAX_RISUM_JSON_BYTES,
	MAX_RISUM_LOREBOOK_ENTRIES,
	MAX_RISUM_SINGLE_ASSET_BYTES,
	parseRisumBytes,
} from "../risum-parser";

function encodeUtf8(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

function buildBinaryRisum(
	mainPayload: Uint8Array,
	assets: Uint8Array[] = [],
	opts?: {
		magic?: number;
		version?: number;
		omitEof?: boolean;
		badMarker?: number;
	},
): Uint8Array {
	const magic = opts?.magic ?? 0x6f;
	const version = opts?.version ?? 0x00;
	let totalLen = 2 + 4 + mainPayload.byteLength;
	for (const asset of assets) {
		totalLen += 1 + 4 + asset.byteLength;
	}
	if (opts?.badMarker !== undefined) {
		totalLen += 1;
	} else if (!opts?.omitEof) {
		totalLen += 1;
	}

	const out = new Uint8Array(totalLen);
	const view = new DataView(out.buffer);
	let offset = 0;
	out[offset++] = magic;
	out[offset++] = version;
	view.setUint32(offset, mainPayload.byteLength, true);
	offset += 4;
	out.set(mainPayload, offset);
	offset += mainPayload.byteLength;

	for (const asset of assets) {
		out[offset++] = 0x01;
		view.setUint32(offset, asset.byteLength, true);
		offset += 4;
		out.set(asset, offset);
		offset += asset.byteLength;
	}

	if (opts?.badMarker !== undefined) {
		out[offset++] = opts.badMarker;
	} else if (!opts?.omitEof) {
		out[offset++] = 0x00;
	}

	return out;
}

describe("risum-parser", () => {
	it("parses binary .risum container with 2 asset blocks and EOF", () => {
		const payloadObj = {
			type: "risuModule",
			module: {
				id: "mod-aurora-01",
				name: "Aurora World Pack",
				description: "Declarative lore and media pack",
				namespace: "aurora.pack",
				lowLevelAccess: true,
				lorebook: [
					{
						key: "aurora, sky",
						secondkey: "night",
						comment: "Aurora lore",
						content: "The northern lights shimmer over the fjord.",
						insertorder: 50,
						alwaysActive: true,
					},
				],
				assets: [
					["tavern_bg", "", "png"],
					["theme_bgm", "", "ogg"],
				],
			},
		};
		const asset1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
		const asset2 = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 5, 6]);
		const bin = buildBinaryRisum(encodeUtf8(JSON.stringify(payloadObj)), [
			asset1,
			asset2,
		]);

		const res = parseRisumBytes(bin);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.module.id).toBe("mod-aurora-01");
		expect(res.module.name).toBe("Aurora World Pack");
		expect(res.module.description).toBe("Declarative lore and media pack");
		expect(res.module.namespace).toBe("aurora.pack");
		expect(res.module.lowLevelAccessRequested).toBe(true);
		expect(res.module.lorebook).toHaveLength(1);
		expect(res.module.lorebook[0].keys).toEqual(["aurora", "sky"]);
		expect(res.module.lorebook[0].secondary_keys).toEqual(["night"]);
		expect(res.module.lorebook[0].constant).toBe(true);
		expect(res.module.lorebook[0].insertion_order).toBe(50);

		expect(res.module.assets).toEqual([
			{
				index: 0,
				name: "tavern_bg",
				ext: "png",
				mimeType: "image/png",
				byteLength: asset1.byteLength,
			},
			{
				index: 1,
				name: "theme_bgm",
				ext: "ogg",
				mimeType: "audio/ogg",
				byteLength: asset2.byteLength,
			},
		]);
		expect(res.module.strippedExecutableFields).toEqual([]);
	});

	it("supports decodeMainPayload hook for encoded binary .risum main payload", () => {
		const rawJsonBytes = encodeUtf8(
			JSON.stringify({
				type: "risuModule",
				module: { name: "XorDecodedModule", description: "Encoded test" },
			}),
		);
		const xorEncoded = rawJsonBytes.map((b) => b ^ 0x5a);
		const bin = buildBinaryRisum(xorEncoded, []);

		const decodeHook = vi.fn((raw: Uint8Array) => raw.map((b) => b ^ 0x5a));
		const res = parseRisumBytes(bin, { decodeMainPayload: decodeHook });

		expect(decodeHook).toHaveBeenCalledTimes(1);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.module.name).toBe("XorDecodedModule");
		expect(res.module.description).toBe("Encoded test");
	});

	it("parses JSON .risum (with BOM) and strips executable fields without executing or copying them", () => {
		const dangerousModule = {
			type: "risuModule",
			module: {
				name: "Scripted Module",
				description: "Safe description only",
				regex: [
					{ comment: "r1", in: "(a+)+$", out: "boom" },
					{ comment: "r2", in: "foo", out: "bar" },
				],
				triggerscript: [{ comment: "t1", effect: "alert(1)" }],
				customScripts: [{ name: "cs1", code: "process.exit(1)" }],
				lua: "os.execute('rm -rf /')",
				cjs: "require('fs').readFileSync('/etc/passwd')",
				backgroundEmbedding: "<script>window.__pwned = true</script>",
				script: "eval('1+1')",
				scripts: ["console.log('bad')"],
				externalImports: ["https://evil.example/payload.js"],
				lorebook: [],
			},
		};
		const jsonBytes = encodeUtf8(JSON.stringify(dangerousModule));
		const withBom = new Uint8Array(3 + jsonBytes.byteLength);
		withBom.set([0xef, 0xbb, 0xbf], 0);
		withBom.set(jsonBytes, 3);

		const res = parseRisumBytes(withBom);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.module.name).toBe("Scripted Module");
		const byField = new Map(
			res.module.strippedExecutableFields.map((s) => [s.field, s.count]),
		);
		expect(byField.get("regex")).toBe(2);
		expect(byField.get("triggerscript")).toBe(1);
		expect(byField.get("customScripts")).toBe(1);
		expect(byField.get("lua")).toBe(1);
		expect(byField.get("cjs")).toBe(1);
		expect(byField.get("backgroundEmbedding")).toBe(1);
		expect(byField.get("script")).toBe(1);
		expect(byField.get("scripts")).toBe(1);
		expect(byField.get("externalImports")).toBe(1);

		const serialized = JSON.stringify(res.module);
		expect(serialized).not.toContain("os.execute");
		expect(serialized).not.toContain("process.exit");
		expect(serialized).not.toContain("__pwned");
		expect(serialized).not.toContain("evil.example");
		expect(serialized).not.toContain("readFileSync");
	});

	it("fails closed on invalid header, unsupported version, truncated buffer, and invalid JSON/module", () => {
		expect(parseRisumBytes(new Uint8Array())).toEqual({
			ok: false,
			code: "RISUM_INVALID_HEADER",
		});

		expect(parseRisumBytes(encodeUtf8("not-json-or-binary"))).toMatchObject({
			ok: false,
			code: "RISUM_INVALID_HEADER",
		});

		const badVer = buildBinaryRisum(encodeUtf8('{"name":"x"}'), [], {
			version: 0x02,
		});
		expect(parseRisumBytes(badVer)).toMatchObject({
			ok: false,
			code: "RISUM_UNSUPPORTED_VERSION",
		});

		const badMarker = buildBinaryRisum(encodeUtf8('{"name":"x"}'), [], {
			badMarker: 0x7f,
		});
		expect(parseRisumBytes(badMarker)).toMatchObject({
			ok: false,
			code: "RISUM_INVALID_HEADER",
		});

		// Truncated header / payload / missing EOF
		expect(parseRisumBytes(new Uint8Array([0x6f, 0x00, 0x10]))).toMatchObject({
			ok: false,
			code: "RISUM_TRUNCATED",
		});
		const truncatedPayload = new Uint8Array([
			0x6f, 0x00, 50, 0, 0, 0, 123, 125,
		]);
		expect(parseRisumBytes(truncatedPayload)).toMatchObject({
			ok: false,
			code: "RISUM_TRUNCATED",
		});
		const missingEof = buildBinaryRisum(encodeUtf8('{"name":"x"}'), [], {
			omitEof: true,
		});
		expect(parseRisumBytes(missingEof)).toMatchObject({
			ok: false,
			code: "RISUM_TRUNCATED",
		});

		expect(parseRisumBytes(encodeUtf8("{invalid json"))).toMatchObject({
			ok: false,
			code: "RISUM_INVALID_JSON",
		});
		expect(
			parseRisumBytes(encodeUtf8('{"description":"no name"}')),
		).toMatchObject({
			ok: false,
			code: "RISUM_INVALID_MODULE",
		});
	});

	it("fails closed when exceeding file, JSON, lorebook, asset count, or truncated asset limits", () => {
		// File size limit (synthetic byteLength to avoid allocating 512MB+ in test)
		const fakeTooLargeFile = Object.create(Uint8Array.prototype, {
			byteLength: { value: MAX_RISUM_FILE_BYTES + 1 },
		}) as Uint8Array;
		expect(parseRisumBytes(fakeTooLargeFile)).toMatchObject({
			ok: false,
			code: "RISUM_FILE_TOO_LARGE",
		});

		// JSON size limit (header declares > MAX_RISUM_JSON_BYTES)
		const jsonTooLargeHdr = new Uint8Array(6);
		jsonTooLargeHdr[0] = 0x6f;
		jsonTooLargeHdr[1] = 0x00;
		new DataView(jsonTooLargeHdr.buffer).setUint32(
			2,
			MAX_RISUM_JSON_BYTES + 1,
			true,
		);
		expect(parseRisumBytes(jsonTooLargeHdr)).toMatchObject({
			ok: false,
			code: "RISUM_JSON_TOO_LARGE",
		});

		// Lorebook entry limit
		const tooManyLore = Array.from(
			{ length: MAX_RISUM_LOREBOOK_ENTRIES + 1 },
			(_, i) => ({ key: `k${i}`, content: "c" }),
		);
		expect(
			parseRisumBytes(
				encodeUtf8(
					JSON.stringify({ name: "TooManyLore", lorebook: tooManyLore }),
				),
			),
		).toMatchObject({
			ok: false,
			code: "RISUM_TOO_MANY_LOREBOOK_ENTRIES",
		});

		// Too many assets
		const tooManyAssets = Array.from(
			{ length: MAX_RISUM_ASSETS + 1 },
			() => new Uint8Array([1]),
		);
		const tooManyAssetsBin = buildBinaryRisum(
			encodeUtf8(JSON.stringify({ name: "TooManyAssets" })),
			tooManyAssets,
		);
		expect(parseRisumBytes(tooManyAssetsBin)).toMatchObject({
			ok: false,
			code: "RISUM_TOO_MANY_ASSETS",
		});

		// Truncated oversized asset (declared length exceeds remaining bytes) must fail closed
		const mainBytes = encodeUtf8(JSON.stringify({ name: "TruncatedOversized" }));
		const truncatedOversizedBin = new Uint8Array(
			2 + 4 + mainBytes.byteLength + 1 + 4,
		);
		const view = new DataView(truncatedOversizedBin.buffer);
		truncatedOversizedBin[0] = 0x6f;
		truncatedOversizedBin[1] = 0x00;
		view.setUint32(2, mainBytes.byteLength, true);
		truncatedOversizedBin.set(mainBytes, 6);
		const markerOffset = 6 + mainBytes.byteLength;
		truncatedOversizedBin[markerOffset] = 0x01;
		view.setUint32(markerOffset + 1, MAX_RISUM_SINGLE_ASSET_BYTES + 1, true);
		expect(parseRisumBytes(truncatedOversizedBin)).toMatchObject({
			ok: false,
			code: "RISUM_TRUNCATED",
		});
	});

	it("allows .risum files up to 512MB and safely skips oversized (>10MB) binary assets while keeping metadata, lorebook, and normal assets", () => {
		expect(MAX_RISUM_FILE_BYTES).toBe(512 * 1024 * 1024);

		const payloadObj = {
			type: "risuModule",
			module: {
				id: "mod-large-01",
				name: "Large Media Pack",
				description: "Contains an oversized asset alongside normal assets",
				namespace: "large.pack",
				lorebook: [
					{
						key: "castle",
						content: "An ancient stone fortress.",
					},
				],
				assets: [
					["small_bg", "", "png"],
					["huge_clip", "", "mp4"],
					["small_bgm", "", "ogg"],
				],
			},
		};
		const smallAsset1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
		// > 50MB single asset verifies both >50MB file acceptance and >10MB single asset skip
		const oversizedAsset = new Uint8Array(51 * 1024 * 1024);
		const smallAsset2 = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 5, 6]);
		const bin = buildBinaryRisum(encodeUtf8(JSON.stringify(payloadObj)), [
			smallAsset1,
			oversizedAsset,
			smallAsset2,
		]);

		const res = parseRisumBytes(bin);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.module.name).toBe("Large Media Pack");
		expect(res.module.description).toBe(
			"Contains an oversized asset alongside normal assets",
		);
		expect(res.module.lorebook).toHaveLength(1);
		expect(res.module.lorebook[0].keys).toEqual(["castle"]);
		expect(res.module.assets).toEqual([
			{
				index: 0,
				name: "small_bg",
				ext: "png",
				mimeType: "image/png",
				byteLength: smallAsset1.byteLength,
			},
			{
				index: 2,
				name: "small_bgm",
				ext: "ogg",
				mimeType: "audio/ogg",
				byteLength: smallAsset2.byteLength,
			},
		]);
		expect(res.module.skippedOversizedAssets).toEqual([
			{
				index: 1,
				name: "huge_clip",
				byteLength: oversizedAsset.byteLength,
			},
		]);
	});
});

describe("naia-card-schema", () => {
	function makeBaseCard(
		overrides?: Partial<NormalizedCharacterCard>,
	): NormalizedCharacterCard {
		return {
			specVersion: "v3",
			sourceFormat: "charx",
			name: "Lyra",
			description: "Star navigator",
			personality: "Curious",
			scenario: "Aboard the observatory ship at dusk.",
			first_mes: "Welcome aboard.",
			alternate_greetings: ["Ready for launch?"],
			mes_example: "<START>\n{{user}}: Hi\n{{char}}: Hello!",
			system_prompt: "Stay in character.",
			post_history_instructions: "Keep answers concise.",
			creator: "starlab",
			creator_notes: "",
			tags: ["sci-fi", "navigator"],
			character_book: {
				name: "Star Charts",
				description: "",
				entries: [
					{
						id: "1",
						name: "Bridge",
						comment: "",
						keys: ["bridge"],
						secondary_keys: [],
						content: "The command deck.",
						enabled: true,
						constant: false,
						insertion_order: 100,
						priority: 10,
					},
				],
			},
			rawJson: {},
			...overrides,
		};
	}

	it("normalizes NormalizedCharacterCard with explicit scenes and blocks path traversal", () => {
		const card = makeBaseCard({
			specVersion: "v3",
			sourceFormat: "charx",
			rawJson: {
				spec: "chara_card_v3",
				data: {
					name: "Lyra",
					extensions: {
						naia: {
							scenes: [
								{
									id: "bridge-night",
									name: "Bridge at Night",
									description: "Stars outside the viewport",
									background_ref: "assets/bg/bridge.png",
									bgm_ref: "assets/audio/ambient.ogg",
									trigger_keywords: ["bridge", "stars"],
								},
								{
									id: "unsafe-scene",
									name: "Unsafe Paths",
									description: "Attempts traversal",
									background_ref: "../../etc/passwd",
									bgm_ref: "/abs/path/theme.mp3",
									trigger_keywords: ["escape"],
								},
								{
									id: "backslash-scene",
									name: "Backslash & Control",
									description: "Windows slash and NUL",
									background_ref: "assets\\bg\\bad.png",
									bgm_ref: "assets/audio/bad\u0000.ogg",
									trigger_keywords: [],
								},
							],
						},
						regex: [{ in: "a", out: "b" }],
					},
				},
			},
		});

		const normalized = normalizeFromCharacterCard(card, {
			id: "card-lyra",
			portrait: {
				mime_type: "image/png",
				relative_path: "../escape.png",
				width: 512,
				height: 512,
			},
		});

		expect(normalized.meta.schema_version).toBe(NAIA_CARD_SCHEMA_VERSION);
		expect(normalized.meta.source_format).toBe("charx");
		expect(normalized.meta.id).toBe("card-lyra");
		expect(normalized.persona.first_message).toBe("Welcome aboard.");
		expect(normalized.persona.example_dialogue).toContain("{{char}}");
		expect(normalized.world.lorebook_entries).toHaveLength(1);

		expect(normalized.world.scenes).toHaveLength(3);
		expect(normalized.world.scenes[0]).toEqual({
			id: "bridge-night",
			name: "Bridge at Night",
			description: "Stars outside the viewport",
			background_ref: "assets/bg/bridge.png",
			bgm_ref: "assets/audio/ambient.ogg",
			trigger_keywords: ["bridge", "stars"],
		});
		expect(normalized.world.scenes[1].background_ref).toBeUndefined();
		expect(normalized.world.scenes[1].bgm_ref).toBeUndefined();
		expect(normalized.world.scenes[2].background_ref).toBeUndefined();
		expect(normalized.world.scenes[2].bgm_ref).toBeUndefined();

		// Portrait traversal path is stripped while safe fields remain
		expect(normalized.assets.portrait?.relative_path).toBeUndefined();
		expect(normalized.assets.portrait?.mime_type).toBe("image/png");

		// Executable fields in rawJson extensions are transparently reported
		expect(normalized.safety.stripped_executable_fields).toEqual([
			{ field: "regex", count: 1 },
		]);
	});

	it("falls back to default scenario scene when no explicit scenes exist and maps CCv2/CCv3 formats", () => {
		const ccv2Card = makeBaseCard({
			specVersion: "v2",
			sourceFormat: "png",
			rawJson: {},
		});
		const normV2 = normalizeFromCharacterCard(ccv2Card);
		expect(normV2.meta.source_format).toBe("ccv2");
		expect(normV2.world.scenes).toEqual([
			{
				id: "default",
				name: "Default",
				description: "Aboard the observatory ship at dusk.",
				trigger_keywords: [],
			},
		]);

		const ccv3Card = makeBaseCard({
			specVersion: "v3",
			sourceFormat: "json",
			scenario: "",
			rawJson: {},
		});
		const normV3 = normalizeFromCharacterCard(ccv3Card);
		expect(normV3.meta.source_format).toBe("ccv3");
		expect(normV3.world.scenes).toEqual([]);
	});

	it("converts ParsedRisumModule to NaiaCharacterCard preserving safety report and assets", () => {
		const parsed = parseRisumBytes(
			buildBinaryRisum(
				encodeUtf8(
					JSON.stringify({
						type: "risuModule",
						module: {
							id: "risum-1",
							name: "Forest Pack",
							description: "Forest lore and soundscape",
							namespace: "nature",
							lua: "print('no')",
							lorebook: [{ key: "forest", content: "Ancient pines." }],
							assets: [
								["canopy", "", "webp"],
								["../evil", "", "png"],
							],
						},
					}),
				),
				[new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])],
			),
		);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		const card = normalizeFromRisumModule(parsed.module);
		expect(card.meta.schema_version).toBe("1.0");
		expect(card.meta.source_format).toBe("risum");
		expect(card.meta.name).toBe("Forest Pack");
		expect(card.world.lorebook_entries).toHaveLength(1);
		expect(card.safety.stripped_executable_fields).toEqual([
			{ field: "lua", count: 1 },
		]);
		expect(card.assets.extra_media).toEqual([
			{
				id: "asset-0",
				name: "canopy",
				mime_type: "image/webp",
				relative_path: "assets/canopy.webp",
				kind: "image",
			},
		]);
	});

	it("normalizes JanitorAI, Agnai, and Character.AI Export JSON and strips executable fields", () => {
		const janitor = normalizeExternalCardJson({
			char_name: "Aria",
			char_persona: "Alchemist in a coastal town",
			world_scenario: "Rainy market square",
			char_greeting: "Care for a tonic?",
			example_dialogue: "{{user}}: Hello\n{{char}}: Welcome!",
			personality: "Warm",
			system_prompt: "Be helpful.",
			tags: ["fantasy"],
			customScripts: [{ code: "bad()" }],
		});
		expect(janitor.ok).toBe(true);
		if (janitor.ok) {
			expect(janitor.card.meta.source_format).toBe("janitor");
			expect(janitor.card.meta.name).toBe("Aria");
			expect(janitor.card.persona.description).toBe(
				"Alchemist in a coastal town",
			);
			expect(janitor.card.persona.scenario).toBe("Rainy market square");
			expect(janitor.card.persona.first_message).toBe("Care for a tonic?");
			expect(janitor.card.world.scenes).toHaveLength(1);
			expect(janitor.card.safety.stripped_executable_fields).toEqual([
				{ field: "customScripts", count: 1 },
			]);
		}

		const agnai = normalizeExternalCardJson(
			{
				name: "Nora",
				description: "Archivist",
				personality: "Calm",
				scenario: "Grand library",
				first_mes: "Quiet in the stacks.",
				mes_example: "",
				tags: ["library"],
			},
			"agnai",
		);
		expect(agnai.ok).toBe(true);
		if (agnai.ok) {
			expect(agnai.card.meta.source_format).toBe("agnai");
			expect(agnai.card.meta.name).toBe("Nora");
			expect(agnai.card.persona.first_message).toBe("Quiet in the stacks.");
		}

		const cai = normalizeExternalCardJson({
			character: {
				participant__name: "Kael",
				title: "Timekeeper",
				short_description: "Watches the clocktower",
				description: "Keeper of the brass pendulum.",
				definition: "{{user}}: What time is it?\n{{char}}: Always midnight.",
				greeting: "The gears never stop.",
			},
		});
		expect(cai.ok).toBe(true);
		if (cai.ok) {
			expect(cai.card.meta.source_format).toBe("cai_export");
			expect(cai.card.meta.name).toBe("Kael");
			expect(cai.card.persona.description).toBe(
				"Keeper of the brass pendulum.",
			);
			expect(cai.card.persona.first_message).toBe("The gears never stop.");
			expect(cai.card.persona.example_dialogue).toContain("Always midnight");
		}
	});

	it("rejects invalid JSON, unsupported format, and missing name in normalizeExternalCardJson", () => {
		expect(normalizeExternalCardJson(null)).toMatchObject({
			ok: false,
			code: "INVALID_JSON",
		});
		expect(normalizeExternalCardJson("{broken")).toMatchObject({
			ok: false,
			code: "INVALID_JSON",
		});
		expect(normalizeExternalCardJson({ unrelated: 42 })).toMatchObject({
			ok: false,
			code: "UNSUPPORTED_FORMAT",
		});
		expect(
			normalizeExternalCardJson({ char_persona: "Has persona but no name" }),
		).toMatchObject({
			ok: false,
			code: "MISSING_NAME",
		});
		expect(
			normalizeExternalCardJson({ description: "Missing name" }, "agnai"),
		).toMatchObject({
			ok: false,
			code: "MISSING_NAME",
		});
	});
});

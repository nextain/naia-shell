// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { CharCardApp } from "../CharCardApp";
import {
	type CardParseResult,
	computeCrc32,
	parseCharacterCardBytes,
} from "../card-parser";
import { createMemoryCardStorage } from "../card-store";
import {
	CHARCARD_ENGLISH_MESSAGES,
	CHARCARD_KOREAN_MESSAGES,
	type CharCardMessageKey,
	charCardText,
} from "../locales/messages";
import { NAIA_CARD_SCHEMA_VERSION } from "../naia-card-schema";
import { NCT_FORMAT_VERSION } from "../nct-package";

afterEach(() => {
	cleanup();
});

function encodeUtf8(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const p of parts) {
		out.set(p, offset);
		offset += p.byteLength;
	}
	return out;
}

function buildBinaryRisum(
	payloadObj: unknown,
	assets: Uint8Array[] = [],
): Uint8Array {
	const mainPayload = encodeUtf8(JSON.stringify(payloadObj));
	let totalLen = 2 + 4 + mainPayload.byteLength + 1;
	for (const asset of assets) {
		totalLen += 1 + 4 + asset.byteLength;
	}
	const out = new Uint8Array(totalLen);
	const view = new DataView(out.buffer);
	let offset = 0;
	out[offset++] = 0x6f;
	out[offset++] = 0x00;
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
	out[offset++] = 0x00;
	return out;
}

function buildStoredZip(
	entries: Array<{ name: string; data: Uint8Array }>,
): Uint8Array {
	const localChunks: Uint8Array[] = [];
	const cdChunks: Uint8Array[] = [];
	let localOffset = 0;

	for (const entry of entries) {
		const nameBytes = encodeUtf8(entry.name);
		const crc = computeCrc32(entry.data);
		const size = entry.data.byteLength;

		const lh = new Uint8Array(30 + nameBytes.byteLength);
		const lhView = new DataView(lh.buffer);
		lhView.setUint32(0, 0x04034b50, true);
		lhView.setUint16(4, 20, true);
		lhView.setUint16(6, 0, true);
		lhView.setUint16(8, 0, true);
		lhView.setUint32(14, crc, true);
		lhView.setUint32(18, size, true);
		lhView.setUint32(22, size, true);
		lhView.setUint16(26, nameBytes.byteLength, true);
		lhView.setUint16(28, 0, true);
		lh.set(nameBytes, 30);
		localChunks.push(lh, entry.data);

		const cdh = new Uint8Array(46 + nameBytes.byteLength);
		const cdhView = new DataView(cdh.buffer);
		cdhView.setUint32(0, 0x02014b50, true);
		cdhView.setUint16(4, 20, true);
		cdhView.setUint16(6, 20, true);
		cdhView.setUint16(8, 0, true);
		cdhView.setUint16(10, 0, true);
		cdhView.setUint32(16, crc, true);
		cdhView.setUint32(20, size, true);
		cdhView.setUint32(24, size, true);
		cdhView.setUint16(28, nameBytes.byteLength, true);
		cdhView.setUint16(30, 0, true);
		cdhView.setUint16(32, 0, true);
		cdhView.setUint32(42, localOffset, true);
		cdh.set(nameBytes, 46);
		cdChunks.push(cdh);

		localOffset += lh.byteLength + size;
	}

	const cdAll = concatBytes(cdChunks);
	const eocd = new Uint8Array(22);
	const eocdView = new DataView(eocd.buffer);
	eocdView.setUint32(0, 0x06054b50, true);
	eocdView.setUint16(8, entries.length, true);
	eocdView.setUint16(10, entries.length, true);
	eocdView.setUint32(12, cdAll.byteLength, true);
	eocdView.setUint32(16, localOffset, true);

	return concatBytes([...localChunks, cdAll, eocd]);
}

function buildPngWithCardChunk(
	keyword: "ccv3" | "chara",
	cardObj: unknown,
): Uint8Array {
	const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
	const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
		const out = new Uint8Array(12 + data.byteLength);
		const view = new DataView(out.buffer);
		view.setUint32(0, data.byteLength, false);
		for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
		out.set(data, 8);
		const crc = computeCrc32(out.subarray(4, 8 + data.byteLength));
		view.setUint32(8 + data.byteLength, crc, false);
		return out;
	};
	const ihdr = new Uint8Array(13);
	const ihdrView = new DataView(ihdr.buffer);
	ihdrView.setUint32(0, 64, false);
	ihdrView.setUint32(4, 64, false);
	ihdr[8] = 8;
	ihdr[9] = 6;

	const jsonUtf8 = encodeUtf8(JSON.stringify(cardObj));
	let binStr = "";
	for (const b of jsonUtf8) binStr += String.fromCharCode(b);
	const b64 = btoa(binStr);
	const kwBytes = encodeUtf8(keyword);
	const b64Bytes = encodeUtf8(b64);
	const textData = new Uint8Array(kwBytes.byteLength + 1 + b64Bytes.byteLength);
	textData.set(kwBytes, 0);
	textData[kwBytes.byteLength] = 0;
	textData.set(b64Bytes, kwBytes.byteLength + 1);

	return concatBytes([
		sig,
		makeChunk("IHDR", ihdr),
		makeChunk("tEXt", textData),
		makeChunk("IEND", new Uint8Array(0)),
	]);
}

function buildValidNctZip(
	cardObj: unknown,
	extraEntries: Array<{ name: string; data: Uint8Array }> = [],
): Uint8Array {
	const manifest = {
		format_version: NCT_FORMAT_VERSION,
		id: "theme-starlight",
		name: "Starlight Stage",
		version: "1.0.0",
		author: "NaiaAuthor",
		entry_card: "card.json",
		avatar: {
			path: "avatar.nva",
			speech_tier: "light",
		},
		scenes: [
			{ id: "lobby", name: "Lobby", background: "backgrounds/lobby.webp" },
			{ id: "garden", name: "Garden", background: "backgrounds/lobby.webp" },
		],
	};
	return buildStoredZip([
		{ name: "manifest.json", data: encodeUtf8(JSON.stringify(manifest)) },
		{ name: "card.json", data: encodeUtf8(JSON.stringify(cardObj)) },
		{ name: "avatar.nva", data: new Uint8Array([1, 2, 3, 4]) },
		{ name: "backgrounds/lobby.webp", data: new Uint8Array([5, 6, 7, 8]) },
		...extraEntries,
	]);
}

describe("charcard .risum & .nct end-to-end integration", () => {
	it("parses binary and JSON .risum via parseCharacterCardBytes, strips executable scripts without executing or leaking them into rawJson, and rejects invalid .risum with RISUM_PARSE_FAILED", async () => {
		const secretScript = "globalThis.__risum_pwned = true; process.exit(1);";
		const risumPayload = {
			type: "risuModule",
			module: {
				id: "aurora-mod",
				name: "Aurora Lore Pack",
				description: "Northern lights setting",
				namespace: "aurora.world",
				lorebook: [
					{
						key: "aurora, sky",
						content: "The aurora glows above the harbor.",
						alwaysActive: true,
					},
				],
				regex: [{ in: "foo", out: "bar" }],
				lua: secretScript,
				triggerscript: [{ effect: secretScript }],
			},
		};

		// 1) Binary .risum detected by 0x6f 0x00 magic even without extension
		const binBytes = buildBinaryRisum(risumPayload, [
			new Uint8Array([1, 2, 3]),
		]);
		const binResult = await parseCharacterCardBytes(binBytes, "aurora.bin");
		expect(binResult.ok).toBe(true);
		if (!binResult.ok) return;

		expect(binResult.card.sourceFormat).toBe("risum");
		expect(binResult.card.specVersion).toBe("v3");
		expect(binResult.card.name).toBe("Aurora Lore Pack");
		expect(binResult.card.description).toBe("Northern lights setting");
		expect(binResult.card.character_book.entries).toHaveLength(1);
		expect(binResult.naiaCard?.meta.schema_version).toBe(
			NAIA_CARD_SCHEMA_VERSION,
		);
		expect(binResult.naiaCard?.meta.source_format).toBe("risum");
		expect(binResult.strippedExecutableFields).toEqual(
			expect.arrayContaining([
				{ field: "regex", count: 1 },
				{ field: "lua", count: 1 },
				{ field: "triggerscript", count: 1 },
			]),
		);
		expect(JSON.stringify(binResult.card.rawJson)).not.toContain(secretScript);
		expect(
			(globalThis as Record<string, unknown>).__risum_pwned,
		).toBeUndefined();

		// 2) JSON .risum detected by .risum extension
		const jsonBytes = encodeUtf8(JSON.stringify(risumPayload));
		const jsonResult = await parseCharacterCardBytes(jsonBytes, "aurora.risum");
		expect(jsonResult.ok).toBe(true);
		if (!jsonResult.ok) return;
		expect(jsonResult.card.sourceFormat).toBe("risum");
		expect(jsonResult.naiaCard?.meta.source_format).toBe("risum");

		// 3) Invalid .risum fails closed with RISUM_PARSE_FAILED
		const badResult = await parseCharacterCardBytes(
			encodeUtf8("not-valid-risum"),
			"broken.risum",
		);
		expect(badResult.ok).toBe(false);
		if (!badResult.ok) {
			expect(badResult.code).toBe("RISUM_PARSE_FAILED");
			expect(badResult.detail).toBeTruthy();
		}
	});

	it("parses valid .nct with CCv3 card.json and NaiaCharacterCard v1 card.json, and fail-closed rejects .nct containing .js with NCT_PARSE_FAILED", async () => {
		// 1) .nct with CCv3 card.json
		const ccv3Card = {
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "Luna Theme",
				description: "Stargazer",
				first_mes: "Welcome to the observatory!",
				creator: "NaiaAuthor",
			},
		};
		const ccv3Nct = buildValidNctZip(ccv3Card);
		const ccv3Res = await parseCharacterCardBytes(ccv3Nct, "luna-theme.nct");
		expect(ccv3Res.ok).toBe(true);
		if (!ccv3Res.ok) return;
		expect(ccv3Res.card.sourceFormat).toBe("nct");
		expect(ccv3Res.card.name).toBe("Luna Theme");
		expect(ccv3Res.naiaCard?.meta.schema_version).toBe(
			NAIA_CARD_SCHEMA_VERSION,
		);
		expect(ccv3Res.naiaCard?.meta.name).toBe("Luna Theme");
		expect(ccv3Res.nctPackage?.manifest.name).toBe("Starlight Stage");
		expect(ccv3Res.nctPackage?.manifest.scenes).toHaveLength(2);

		// 2) .nct with NaiaCharacterCard v1 card.json
		const naiaV1Card = {
			meta: {
				schema_version: "1.0",
				source_format: "ccv3",
				id: "sola-v1",
				name: "Sola V1",
				creator: "NaiaStudio",
				tags: ["stage", "music"],
			},
			persona: {
				description: "Stage vocalist",
				personality: "Bright",
				scenario: "Concert hall",
				first_message: "Ready for the encore?",
				alternate_greetings: ["Hello everyone!"],
				system_prompt: "",
				post_history_instructions: "",
				example_dialogue: "",
			},
			world: {
				lorebook_entries: [
					{
						id: "e1",
						name: "Hall",
						comment: "",
						keys: ["concert"],
						secondary_keys: [],
						content: "A grand hall with golden acoustics.",
						enabled: true,
						constant: false,
						insertion_order: 100,
						priority: 10,
					},
				],
				scenes: [],
			},
			assets: {
				extra_media: [],
			},
			safety: {
				stripped_executable_fields: [],
			},
		};
		const v1Nct = buildValidNctZip(naiaV1Card);
		const v1Res = await parseCharacterCardBytes(v1Nct, "sola-v1.nct");
		expect(v1Res.ok).toBe(true);
		if (!v1Res.ok) return;
		expect(v1Res.card.sourceFormat).toBe("nct");
		expect(v1Res.card.name).toBe("Sola V1");
		expect(v1Res.card.first_mes).toBe("Ready for the encore?");
		expect(v1Res.card.character_book.entries).toHaveLength(1);
		expect(v1Res.naiaCard?.meta.schema_version).toBe(NAIA_CARD_SCHEMA_VERSION);
		expect(v1Res.naiaCard?.meta.name).toBe("Sola V1");
		expect(v1Res.nctPackage?.manifest.id).toBe("theme-starlight");

		// 3) .nct containing forbidden .js file must fail-closed with NCT_PARSE_FAILED
		const maliciousNct = buildValidNctZip(ccv3Card, [
			{ name: "evil.js", data: encodeUtf8("alert(1)") },
		]);
		const badRes = await parseCharacterCardBytes(maliciousNct, "evil.nct");
		expect(badRes.ok).toBe(false);
		if (!badRes.ok) {
			expect(badRes.code).toBe("NCT_PARSE_FAILED");
			expect(badRes.detail).toBe("NCT_DISALLOWED_FILE_TYPE");
		}
	});

	it("automatically attaches naiaCard to existing .json, .png, and .charx parse results", async () => {
		const cardObj = {
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "Aria",
				description: "Archivist",
				scenario: "Library at dusk",
				first_mes: "Hello!",
			},
		};

		// JSON
		const jsonRes: CardParseResult = await parseCharacterCardBytes(
			encodeUtf8(JSON.stringify(cardObj)),
			"aria.json",
		);
		expect(jsonRes.ok).toBe(true);
		if (jsonRes.ok) {
			expect(jsonRes.naiaCard?.meta.schema_version).toBe(
				NAIA_CARD_SCHEMA_VERSION,
			);
			expect(jsonRes.naiaCard?.meta.name).toBe("Aria");
		}

		// PNG
		const pngBytes = buildPngWithCardChunk("ccv3", cardObj);
		const pngRes = await parseCharacterCardBytes(pngBytes, "aria.png");
		expect(pngRes.ok).toBe(true);
		if (pngRes.ok) {
			expect(pngRes.naiaCard?.meta.schema_version).toBe(
				NAIA_CARD_SCHEMA_VERSION,
			);
			expect(pngRes.naiaCard?.meta.source_format).toBe("ccv3");
		}

		// CHARX
		const charxBytes = buildStoredZip([
			{ name: "card.json", data: encodeUtf8(JSON.stringify(cardObj)) },
		]);
		const charxRes = await parseCharacterCardBytes(charxBytes, "aria.charx");
		expect(charxRes.ok).toBe(true);
		if (charxRes.ok) {
			expect(charxRes.naiaCard?.meta.schema_version).toBe(
				NAIA_CARD_SCHEMA_VERSION,
			);
			expect(charxRes.naiaCard?.meta.source_format).toBe("charx");
		}
	});

	it("exposes .risum and .nct in CharCardApp file input accept and displays import notice for .risum stripped scripts and .nct theme summary", async () => {
		const storage = createMemoryCardStorage();
		render(createElement(CharCardApp, { storage, localeOverride: "ko" }));

		await waitFor(() => {
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled();
		});

		const fileInput = screen.getByTestId("charcard-file-input");
		const acceptAttr = fileInput.getAttribute("accept") ?? "";
		expect(acceptAttr).toContain(".risum");
		expect(acceptAttr).toContain(".nct");

		// Import .risum with executable fields -> displays notice banner
		const risumBytes = buildBinaryRisum({
			type: "risuModule",
			module: {
				id: "risum-ui-test",
				name: "별빛 모듈",
				description: "세계관 확장",
				regex: [{ in: "a", out: "b" }],
				lua: "print('no-exec')",
			},
		});
		const risumFile = new File(
			[new Uint8Array(risumBytes)],
			"starlight.risum",
			{
				type: "application/octet-stream",
			},
		);
		fireEvent.change(fileInput, { target: { files: [risumFile] } });

		await waitFor(() => {
			expect(screen.getByTestId("charcard-detail-name")).toHaveTextContent(
				"별빛 모듈",
			);
		});
		const risumNotice = screen.getByTestId("charcard-import-notice");
		expect(risumNotice).toBeInTheDocument();
		expect(risumNotice.textContent).toContain("2");

		// Import valid .nct -> displays theme name, scene count, and speech tier
		const nctBytes = buildValidNctZip({
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "은하 테마 캐릭터",
				description: "무대 캐릭터",
				first_mes: "반가워요!",
			},
		});
		const nctFile = new File([new Uint8Array(nctBytes)], "starlight.nct", {
			type: "application/zip",
		});
		fireEvent.change(fileInput, { target: { files: [nctFile] } });

		await waitFor(() => {
			expect(screen.getByTestId("charcard-detail-name")).toHaveTextContent(
				"은하 테마 캐릭터",
			);
		});
		const nctNotice = screen.getByTestId("charcard-import-notice");
		expect(nctNotice).toBeInTheDocument();
		expect(nctNotice.textContent).toContain("Starlight Stage");
		expect(nctNotice.textContent).toContain("2");
		expect(nctNotice.textContent).toContain("light");

		// Invalid .nct shows localized NCT_PARSE_FAILED error panel
		const badNctFile = new File(
			[new Uint8Array(encodeUtf8("bad"))],
			"bad.nct",
			{
				type: "application/zip",
			},
		);
		fireEvent.change(fileInput, { target: { files: [badNctFile] } });
		await waitFor(() => {
			expect(screen.getByTestId("charcard-error-panel")).toBeInTheDocument();
		});
		expect(screen.getByTestId("charcard-error-panel").textContent).toContain(
			".nct",
		);
	});

	it("advertises .risum/RISUM and .nct/NCT across all 5 EN/KO user-facing guidance and format-error locale keys", () => {
		const subtitleKeys: CharCardMessageKey[] = [
			"charcard.subtitle",
			"charcard.subtitleMemoryOnly",
		];
		const extensionHintKeys: CharCardMessageKey[] = [
			"charcard.importDropHint",
			"charcard.emptyList",
			"charcard.error.NOT_PNG_OR_JSON",
		];

		for (const key of subtitleKeys) {
			const en = CHARCARD_ENGLISH_MESSAGES[key];
			const ko = CHARCARD_KOREAN_MESSAGES[key];
			expect(en).toContain("PNG, JSON, CHARX, RISUM, or NCT");
			expect(ko).toContain("PNG·JSON·CHARX·RISUM·NCT");
			expect(charCardText(key, undefined, "en")).toBe(en);
			expect(charCardText(key, undefined, "ko")).toBe(ko);
		}

		for (const key of extensionHintKeys) {
			const en = CHARCARD_ENGLISH_MESSAGES[key];
			const ko = CHARCARD_KOREAN_MESSAGES[key];
			expect(en).toContain(".png, .json, .charx, .risum, or .nct");
			expect(ko).toContain(".png, .json, .charx, .risum, .nct");
			expect(charCardText(key, undefined, "en")).toBe(en);
			expect(charCardText(key, undefined, "ko")).toBe(ko);
		}
	});
});

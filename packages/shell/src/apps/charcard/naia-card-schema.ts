import type {
	NormalizedCharacterCard,
	NormalizedLorebookEntry,
} from "./card-parser";
import {
	type ParsedRisumModule,
	type StrippedExecutableField,
	collectStrippedExecutableFields,
} from "./risum-parser";

export const NAIA_CARD_SCHEMA_VERSION = "1.0" as const;

export type NaiaCardSourceFormat =
	| "ccv2"
	| "ccv3"
	| "charx"
	| "risum"
	| "agnai"
	| "janitor"
	| "cai_export";

export interface NaiaCardScene {
	id: string;
	name: string;
	description: string;
	background_ref?: string;
	bgm_ref?: string;
	trigger_keywords: string[];
}

export interface NaiaCardExtraMedia {
	id: string;
	name: string;
	mime_type: string;
	relative_path: string;
	kind: "image" | "audio" | "video" | "other";
}

export interface NaiaCharacterCard {
	meta: {
		schema_version: typeof NAIA_CARD_SCHEMA_VERSION;
		source_format: NaiaCardSourceFormat;
		id: string;
		name: string;
		creator: string;
		tags: string[];
	};
	persona: {
		description: string;
		personality: string;
		scenario: string;
		first_message: string;
		alternate_greetings: string[];
		system_prompt: string;
		post_history_instructions: string;
		example_dialogue: string;
	};
	world: {
		lorebook_entries: NormalizedLorebookEntry[];
		scenes: NaiaCardScene[];
	};
	assets: {
		portrait?: {
			mime_type: string;
			relative_path?: string;
			width?: number;
			height?: number;
		};
		extra_media: NaiaCardExtraMedia[];
	};
	safety: {
		stripped_executable_fields: StrippedExecutableField[];
	};
}

export type ExternalCardNormalizeResult =
	| { ok: true; card: NaiaCharacterCard }
	| {
			ok: false;
			code: "INVALID_JSON" | "UNSUPPORTED_FORMAT" | "MISSING_NAME";
			detail?: string;
	  };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function asStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	for (const item of value) {
		if (typeof item === "string") {
			const trimmed = item.trim();
			if (trimmed.length > 0) out.push(trimmed);
		}
	}
	return out;
}

function hasControlChar(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

/**
 * Validates and normalizes a safe relative asset path.
 * Rejects path traversal (`..`), leading slashes, backslashes, drive letters/schemes,
 * and ASCII control characters.
 */
export function sanitizeRelativePath(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (
		hasControlChar(trimmed) ||
		trimmed.startsWith("/") ||
		trimmed.startsWith("~") ||
		trimmed.includes("\\") ||
		trimmed.includes(":") ||
		trimmed.includes("..")
	) {
		return undefined;
	}
	const segments = trimmed.split("/");
	for (const seg of segments) {
		if (seg === "" || seg === "." || seg === "..") {
			return undefined;
		}
	}
	return trimmed;
}

function inferMediaKind(
	mimeType: string,
): "image" | "audio" | "video" | "other" {
	const lower = mimeType.toLowerCase();
	if (lower.startsWith("image/")) return "image";
	if (lower.startsWith("audio/")) return "audio";
	if (lower.startsWith("video/")) return "video";
	return "other";
}

function slugifyId(name: string, fallback = "card"): string {
	let out = "";
	let prevDash = false;
	for (let i = 0; i < name.length; i++) {
		const ch = name[i].toLowerCase();
		const code = ch.charCodeAt(0);
		const isAlphaNum =
			(code >= 97 && code <= 122) || (code >= 48 && code <= 57);
		if (isAlphaNum) {
			out += ch;
			prevDash = false;
		} else if (!prevDash && out.length > 0) {
			out += "-";
			prevDash = true;
		}
	}
	while (out.endsWith("-")) {
		out = out.slice(0, -1);
	}
	return out || fallback;
}

function findRawScenes(source: Record<string, unknown>): unknown[] | null {
	const dataLayer = isPlainRecord(source.data) ? source.data : null;

	const candidates: unknown[] = [];
	if (dataLayer) {
		if (
			isPlainRecord(dataLayer.extensions) &&
			isPlainRecord(dataLayer.extensions.naia)
		) {
			candidates.push(dataLayer.extensions.naia.scenes);
		}
		candidates.push(dataLayer.scenes);
	}
	if (
		isPlainRecord(source.extensions) &&
		isPlainRecord(source.extensions.naia)
	) {
		candidates.push(source.extensions.naia.scenes);
	}
	candidates.push(source.scenes);

	for (const candidate of candidates) {
		if (Array.isArray(candidate)) {
			return candidate;
		}
	}
	return null;
}

function extractScenes(
	source: Record<string, unknown>,
	scenario: string,
): NaiaCardScene[] {
	const rawScenes = findRawScenes(source);
	const scenes: NaiaCardScene[] = [];

	if (rawScenes) {
		for (let i = 0; i < rawScenes.length; i++) {
			const item = rawScenes[i];
			if (!isPlainRecord(item)) continue;
			const id = asString(item.id).trim() || `scene-${i + 1}`;
			const name = asString(item.name).trim() || id;
			const description = asString(item.description);
			const backgroundRef = sanitizeRelativePath(
				item.background_ref ?? item.background,
			);
			const bgmRef = sanitizeRelativePath(item.bgm_ref ?? item.bgm);
			const triggerKeywords = asStringArray(
				item.trigger_keywords ?? item.keywords,
			);

			scenes.push({
				id,
				name,
				description,
				...(backgroundRef ? { background_ref: backgroundRef } : {}),
				...(bgmRef ? { bgm_ref: bgmRef } : {}),
				trigger_keywords: triggerKeywords,
			});
		}
	}

	if (scenes.length === 0 && scenario.trim().length > 0) {
		scenes.push({
			id: "default",
			name: "Default",
			description: scenario,
			trigger_keywords: [],
		});
	}

	return scenes;
}

function extractExtraMediaFromRawCard(
	rawJson: Record<string, unknown>,
): NaiaCardExtraMedia[] {
	const dataLayer = isPlainRecord(rawJson.data) ? rawJson.data : rawJson;
	const rawAssets = Array.isArray(dataLayer.assets) ? dataLayer.assets : [];
	const out: NaiaCardExtraMedia[] = [];

	for (let i = 0; i < rawAssets.length; i++) {
		const item = rawAssets[i];
		if (!isPlainRecord(item)) continue;
		let rawPath = asString(item.relative_path ?? item.uri).trim();
		if (rawPath.startsWith("embeded://")) {
			rawPath = rawPath.slice("embeded://".length);
		}
		const safePath = sanitizeRelativePath(rawPath);
		if (!safePath) continue;

		const ext = asString(item.ext).trim().toLowerCase();
		const explicitMime = asString(item.mime_type ?? item.mimeType).trim();
		const mimeType =
			explicitMime ||
			(ext === "png"
				? "image/png"
				: ext === "jpg" || ext === "jpeg"
					? "image/jpeg"
					: ext === "webp"
						? "image/webp"
						: ext === "ogg"
							? "audio/ogg"
							: ext === "mp3"
								? "audio/mpeg"
								: ext === "mp4"
									? "video/mp4"
									: "application/octet-stream");

		out.push({
			id: asString(item.id).trim() || `media-${i}`,
			name: asString(item.name).trim() || safePath,
			mime_type: mimeType,
			relative_path: safePath,
			kind: inferMediaKind(mimeType),
		});
	}

	return out;
}

function sanitizePortrait(
	portrait?: NaiaCharacterCard["assets"]["portrait"],
): NaiaCharacterCard["assets"]["portrait"] | undefined {
	if (!portrait) return undefined;
	const safePath = sanitizeRelativePath(portrait.relative_path);
	return {
		mime_type: portrait.mime_type,
		...(safePath ? { relative_path: safePath } : {}),
		...(typeof portrait.width === "number" ? { width: portrait.width } : {}),
		...(typeof portrait.height === "number" ? { height: portrait.height } : {}),
	};
}

export function normalizeFromCharacterCard(
	card: NormalizedCharacterCard,
	opts?: {
		id?: string;
		portrait?: NaiaCharacterCard["assets"]["portrait"];
	},
): NaiaCharacterCard {
	const sourceFormat: NaiaCardSourceFormat =
		card.sourceFormat === "charx"
			? "charx"
			: card.specVersion === "v3"
				? "ccv3"
				: "ccv2";

	const id = opts?.id?.trim() || slugifyId(card.name);
	const portrait = sanitizePortrait(opts?.portrait);
	const scenes = extractScenes(card.rawJson, card.scenario);
	const extraMedia = extractExtraMediaFromRawCard(card.rawJson);
	const strippedExecutableFields = collectStrippedExecutableFields(
		card.rawJson,
	);

	return {
		meta: {
			schema_version: NAIA_CARD_SCHEMA_VERSION,
			source_format: sourceFormat,
			id,
			name: card.name,
			creator: card.creator,
			tags: [...card.tags],
		},
		persona: {
			description: card.description,
			personality: card.personality,
			scenario: card.scenario,
			first_message: card.first_mes,
			alternate_greetings: [...card.alternate_greetings],
			system_prompt: card.system_prompt,
			post_history_instructions: card.post_history_instructions,
			example_dialogue: card.mes_example,
		},
		world: {
			lorebook_entries: card.character_book.entries.map((entry) => ({
				...entry,
				keys: [...entry.keys],
				secondary_keys: [...entry.secondary_keys],
			})),
			scenes,
		},
		assets: {
			...(portrait ? { portrait } : {}),
			extra_media: extraMedia,
		},
		safety: {
			stripped_executable_fields: strippedExecutableFields,
		},
	};
}

export function normalizeFromRisumModule(
	mod: ParsedRisumModule,
): NaiaCharacterCard {
	const extraMedia: NaiaCardExtraMedia[] = [];
	for (const asset of mod.assets) {
		const rawName = asset.name.trim();
		const hasExt =
			asset.ext.length > 0 &&
			rawName.toLowerCase().endsWith(`.${asset.ext.toLowerCase()}`);
		const candidatePath = `assets/${hasExt || !asset.ext ? rawName : `${rawName}.${asset.ext}`}`;
		const safePath = sanitizeRelativePath(candidatePath);
		if (!safePath) continue;

		extraMedia.push({
			id: `asset-${asset.index}`,
			name: rawName || `asset-${asset.index}`,
			mime_type: asset.mimeType,
			relative_path: safePath,
			kind: inferMediaKind(asset.mimeType),
		});
	}

	return {
		meta: {
			schema_version: NAIA_CARD_SCHEMA_VERSION,
			source_format: "risum",
			id: mod.id || slugifyId(mod.name, "risum-module"),
			name: mod.name,
			creator: mod.namespace,
			tags: [],
		},
		persona: {
			description: mod.description,
			personality: "",
			scenario: "",
			first_message: "",
			alternate_greetings: [],
			system_prompt: "",
			post_history_instructions: "",
			example_dialogue: "",
		},
		world: {
			lorebook_entries: mod.lorebook.map((entry) => ({
				...entry,
				keys: [...entry.keys],
				secondary_keys: [...entry.secondary_keys],
			})),
			scenes: [],
		},
		assets: {
			extra_media: extraMedia,
		},
		safety: {
			stripped_executable_fields: mod.strippedExecutableFields.map((s) => ({
				...s,
			})),
		},
	};
}

function hasAnyKey(obj: Record<string, unknown>, keys: string[]): boolean {
	for (const key of keys) {
		if (key in obj && obj[key] !== undefined && obj[key] !== null) {
			return true;
		}
	}
	return false;
}

function detectExternalFormat(
	root: Record<string, unknown>,
	hint?: "agnai" | "janitor" | "cai_export",
): "agnai" | "janitor" | "cai_export" | null {
	if (hint) return hint;

	if (isPlainRecord(root.character)) {
		const ch = root.character;
		if (
			hasAnyKey(ch, [
				"participant__name",
				"definition",
				"greeting",
				"short_description",
				"title",
				"name",
			])
		) {
			return "cai_export";
		}
	}

	if (
		hasAnyKey(root, ["participant__name"]) ||
		(hasAnyKey(root, ["definition"]) &&
			hasAnyKey(root, ["greeting", "short_description", "title", "name"]))
	) {
		return "cai_export";
	}

	const layer = isPlainRecord(root.data) ? root.data : root;
	if (
		hasAnyKey(layer, [
			"char_name",
			"char_persona",
			"world_scenario",
			"char_greeting",
			"example_dialogue",
		])
	) {
		return "janitor";
	}

	if (
		hasAnyKey(layer, [
			"description",
			"personality",
			"scenario",
			"first_mes",
			"mes_example",
			"system_prompt",
			"alternate_greetings",
			"sampleChat",
		])
	) {
		return "agnai";
	}

	return null;
}

function pickFirstString(obj: Record<string, unknown>, keys: string[]): string {
	for (const key of keys) {
		const val = obj[key];
		if (typeof val === "string" && val.length > 0) {
			return val;
		}
	}
	return "";
}

export function normalizeExternalCardJson(
	rawJson: unknown,
	hint?: "agnai" | "janitor" | "cai_export",
): ExternalCardNormalizeResult {
	let parsed: unknown = rawJson;
	if (typeof rawJson === "string") {
		try {
			parsed = JSON.parse(rawJson);
		} catch (err) {
			return {
				ok: false,
				code: "INVALID_JSON",
				detail: err instanceof Error ? err.message : String(err),
			};
		}
	}

	if (!isPlainRecord(parsed)) {
		return {
			ok: false,
			code: "INVALID_JSON",
			detail: "external card JSON root must be an object",
		};
	}

	const format = detectExternalFormat(parsed, hint);
	if (!format) {
		return {
			ok: false,
			code: "UNSUPPORTED_FORMAT",
			detail: "could not identify external character card format",
		};
	}

	const strippedExecutableFields = collectStrippedExecutableFields(parsed);

	if (format === "cai_export") {
		const src = isPlainRecord(parsed.character) ? parsed.character : parsed;
		const name = pickFirstString(src, [
			"participant__name",
			"name",
			"title",
		]).trim();
		if (!name) {
			return {
				ok: false,
				code: "MISSING_NAME",
				detail: "Character.AI export missing participant__name/name/title",
			};
		}

		const description = pickFirstString(src, [
			"description",
			"short_description",
		]);
		const shortDesc = asString(src.short_description);
		const personality = shortDesc && shortDesc !== description ? shortDesc : "";
		const scenario = asString(src.scenario);
		const scenes = extractScenes(parsed, scenario);

		return {
			ok: true,
			card: {
				meta: {
					schema_version: NAIA_CARD_SCHEMA_VERSION,
					source_format: "cai_export",
					id:
						pickFirstString(src, ["external_id", "id"]).trim() ||
						slugifyId(name),
					name,
					creator: pickFirstString(src, ["user__username", "creator"]),
					tags: asStringArray(src.tags),
				},
				persona: {
					description,
					personality,
					scenario,
					first_message: pickFirstString(src, ["greeting", "first_mes"]),
					alternate_greetings: asStringArray(src.alternate_greetings),
					system_prompt: asString(src.system_prompt),
					post_history_instructions: asString(src.post_history_instructions),
					example_dialogue: pickFirstString(src, ["definition", "mes_example"]),
				},
				world: {
					lorebook_entries: [],
					scenes,
				},
				assets: {
					extra_media: [],
				},
				safety: {
					stripped_executable_fields: strippedExecutableFields,
				},
			},
		};
	}

	// JanitorAI / Agnai v2 variant
	const layer = isPlainRecord(parsed.data) ? parsed.data : parsed;
	const name = pickFirstString(layer, ["name", "char_name"]).trim();
	if (!name) {
		return {
			ok: false,
			code: "MISSING_NAME",
			detail: `${format} card missing name/char_name`,
		};
	}

	const description = pickFirstString(layer, ["description", "char_persona"]);
	const personality = asString(layer.personality);
	const scenario = pickFirstString(layer, ["scenario", "world_scenario"]);
	const firstMessage = pickFirstString(layer, [
		"first_mes",
		"char_greeting",
		"greeting",
	]);
	const exampleDialogue = pickFirstString(layer, [
		"mes_example",
		"example_dialogue",
		"sampleChat",
	]);
	const scenes = extractScenes(parsed, scenario);

	return {
		ok: true,
		card: {
			meta: {
				schema_version: NAIA_CARD_SCHEMA_VERSION,
				source_format: format,
				id: asString(layer.id).trim() || slugifyId(name),
				name,
				creator: asString(layer.creator),
				tags: asStringArray(layer.tags),
			},
			persona: {
				description,
				personality,
				scenario,
				first_message: firstMessage,
				alternate_greetings: asStringArray(layer.alternate_greetings),
				system_prompt: asString(layer.system_prompt),
				post_history_instructions: asString(layer.post_history_instructions),
				example_dialogue: exampleDialogue,
			},
			world: {
				lorebook_entries: [],
				scenes,
			},
			assets: {
				extra_media: extractExtraMediaFromRawCard(parsed),
			},
			safety: {
				stripped_executable_fields: strippedExecutableFields,
			},
		},
	};
}

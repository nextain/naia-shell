/**
 * Pure zero-dependency ONNX `ModelProto.metadata_props` scanner for `naia.voice_pack` v1.
 *
 * Reads protobuf field `14` (wire type `2`, `StringStringEntryProto`: field `1` = UTF-8 key,
 * field `2` = UTF-8 value) directly from uncompressed ONNX bytes without loading protobufjs
 * or ONNX Runtime. Never throws on malformed or truncated buffers.
 */

export const VOICE_PACK_METADATA_KEY = "naia.voice_pack";
export const MAX_VOICE_PACK_JSON_BYTES = 64 * 1024; // 64 KiB strict cap
export const MAX_VOICE_PACK_SPEAKERS = 64;
export const MAX_PACK_NAME_LENGTH = 80;
export const MAX_SPEAKER_NAME_LENGTH = 64;

export const VALID_VOICE_PACK_EMOTIONS = Object.freeze([
	"neutral",
	"joy",
	"anger",
	"sadness",
	"fear",
]);

const VALID_EMOTION_SET = new Set(VALID_VOICE_PACK_EMOTIONS);
const UNSAFE_TEXT_CHARS_RE =
	/[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function toUint8Array(input) {
	if (input instanceof Uint8Array) return input;
	if (input instanceof ArrayBuffer) return new Uint8Array(input);
	if (ArrayBuffer.isView(input)) {
		return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
	}
	return null;
}

function readVarint(bytes, offset, end) {
	let result = 0n;
	let shift = 0n;
	let pos = offset;
	while (pos < end) {
		const byte = bytes[pos++];
		result |= BigInt(byte & 0x7f) << shift;
		if ((byte & 0x80) === 0) {
			return { value: result, nextOffset: pos };
		}
		shift += 7n;
		if (shift >= 70n) {
			// Protobuf varints are at most 10 bytes (64-bit)
			return null;
		}
	}
	return null;
}

function sanitizeLabel(raw, maxLength) {
	if (typeof raw !== "string") return "";
	return raw.replace(UNSAFE_TEXT_CHARS_RE, "").trim().slice(0, maxLength);
}

function parseStringStringEntry(bytes, start, end) {
	let offset = start;
	let keyStart = -1;
	let keyEnd = -1;
	let valStart = -1;
	let valEnd = -1;

	while (offset < end) {
		const tagRes = readVarint(bytes, offset, end);
		if (!tagRes) return null;
		offset = tagRes.nextOffset;
		const wireType = Number(tagRes.value & 7n);
		const fieldNumber = Number(tagRes.value >> 3n);
		if (fieldNumber <= 0) return null;

		if (wireType === 0) {
			const v = readVarint(bytes, offset, end);
			if (!v) return null;
			offset = v.nextOffset;
		} else if (wireType === 1) {
			if (offset + 8 > end) return null;
			offset += 8;
		} else if (wireType === 2) {
			const lenRes = readVarint(bytes, offset, end);
			if (!lenRes) return null;
			const len = Number(lenRes.value);
			if (!Number.isSafeInteger(len) || len < 0 || lenRes.nextOffset + len > end) {
				return null;
			}
			const dataStart = lenRes.nextOffset;
			const dataEnd = dataStart + len;
			if (fieldNumber === 1) {
				keyStart = dataStart;
				keyEnd = dataEnd;
			} else if (fieldNumber === 2) {
				valStart = dataStart;
				valEnd = dataEnd;
			}
			offset = dataEnd;
		} else if (wireType === 5) {
			if (offset + 4 > end) return null;
			offset += 4;
		} else {
			return null;
		}
	}

	if (keyStart < 0 || valStart < 0) return null;
	const key = utf8Decoder.decode(bytes.subarray(keyStart, keyEnd));
	if (key !== VOICE_PACK_METADATA_KEY) return null;
	return bytes.subarray(valStart, valEnd);
}

function validateVoicePackPayload(rawJsonBytes) {
	if (
		!rawJsonBytes ||
		rawJsonBytes.byteLength === 0 ||
		rawJsonBytes.byteLength > MAX_VOICE_PACK_JSON_BYTES
	) {
		return null;
	}
	let parsed;
	try {
		parsed = JSON.parse(utf8Decoder.decode(rawJsonBytes));
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return null;
	}
	if (parsed.version !== 1) {
		return null;
	}

	const packName = sanitizeLabel(parsed.packName, MAX_PACK_NAME_LENGTH);

	const speakerMap = new Map();
	if (Array.isArray(parsed.speakers)) {
		for (const entry of parsed.speakers) {
			if (!entry || typeof entry !== "object") continue;
			const id = entry.id;
			if (
				typeof id !== "number" ||
				!Number.isInteger(id) ||
				id < 0 ||
				id >= MAX_VOICE_PACK_SPEAKERS
			) {
				continue;
			}
			if (speakerMap.has(id)) continue;
			const name = sanitizeLabel(entry.name, MAX_SPEAKER_NAME_LENGTH);
			if (!name) continue;
			speakerMap.set(id, { id, name });
		}
	}
	const speakers = Array.from(speakerMap.values()).sort((a, b) => a.id - b.id);

	const defaultSpeaker =
		typeof parsed.defaultSpeaker === "number" &&
		Number.isInteger(parsed.defaultSpeaker) &&
		parsed.defaultSpeaker >= 0 &&
		parsed.defaultSpeaker < MAX_VOICE_PACK_SPEAKERS
			? parsed.defaultSpeaker
			: undefined;

	let emotions;
	if (Array.isArray(parsed.emotions)) {
		const seen = new Set();
		const filtered = [];
		for (const item of parsed.emotions) {
			if (
				typeof item === "string" &&
				VALID_EMOTION_SET.has(item) &&
				!seen.has(item)
			) {
				seen.add(item);
				filtered.push(item);
			}
		}
		if (filtered.length > 0) {
			emotions = filtered;
		}
	}

	return {
		version: 1,
		...(packName ? { packName } : {}),
		...(defaultSpeaker !== undefined ? { defaultSpeaker } : {}),
		speakers,
		...(emotions ? { emotions } : {}),
	};
}

/**
 * Scan uncompressed ONNX `ModelProto` bytes for `metadata_props` entry `"naia.voice_pack"`.
 * Returns a validated & sanitized voice pack object, or `null` if absent or malformed.
 */
export function parseOnnxVoicePackMetadata(modelBytes) {
	try {
		const bytes = toUint8Array(modelBytes);
		if (!bytes || bytes.byteLength === 0) return null;

		const end = bytes.byteLength;
		let offset = 0;

		while (offset < end) {
			const tagRes = readVarint(bytes, offset, end);
			if (!tagRes) return null;
			offset = tagRes.nextOffset;

			const wireType = Number(tagRes.value & 7n);
			const fieldNumber = Number(tagRes.value >> 3n);
			if (fieldNumber <= 0) return null;

			if (wireType === 0) {
				const v = readVarint(bytes, offset, end);
				if (!v) return null;
				offset = v.nextOffset;
			} else if (wireType === 1) {
				if (offset + 8 > end) return null;
				offset += 8;
			} else if (wireType === 2) {
				const lenRes = readVarint(bytes, offset, end);
				if (!lenRes) return null;
				const len = Number(lenRes.value);
				if (!Number.isSafeInteger(len) || len < 0 || lenRes.nextOffset + len > end) {
					return null;
				}
				const dataStart = lenRes.nextOffset;
				const dataEnd = dataStart + len;

				if (fieldNumber === 14) {
					const rawJsonBytes = parseStringStringEntry(bytes, dataStart, dataEnd);
					if (rawJsonBytes) {
						return validateVoicePackPayload(rawJsonBytes);
					}
				}
				offset = dataEnd;
			} else if (wireType === 5) {
				if (offset + 4 > end) return null;
				offset += 4;
			} else {
				return null;
			}
		}

		return null;
	} catch {
		return null;
	}
}

/**
 * Reconcile parsed `naia.voice_pack` metadata against runtime-probed speaker count
 * and emotion tensor support.
 */
export function resolveVoicePackAgainstProbedCount(
	voicePack,
	voiceCount,
	supportsEmotion,
) {
	const safeVoiceCount =
		typeof voiceCount === "number" &&
		Number.isInteger(voiceCount) &&
		voiceCount >= 1
			? Math.min(MAX_VOICE_PACK_SPEAKERS, voiceCount)
			: 1;

	const filteredSpeakers = Array.isArray(voicePack?.speakers)
		? voicePack.speakers.filter(
				(s) =>
					s &&
					typeof s.id === "number" &&
					Number.isInteger(s.id) &&
					s.id >= 0 &&
					s.id < safeVoiceCount &&
					typeof s.name === "string" &&
					s.name.length > 0,
			)
		: [];

	let defaultSpeakerIndex = 0;
	const metaDefault = voicePack?.defaultSpeaker;
	const hasValidMetaDefault =
		typeof metaDefault === "number" &&
		Number.isInteger(metaDefault) &&
		metaDefault >= 0 &&
		metaDefault < safeVoiceCount &&
		(filteredSpeakers.length === 0 ||
			filteredSpeakers.some((s) => s.id === metaDefault));

	if (hasValidMetaDefault) {
		defaultSpeakerIndex = metaDefault;
	} else if (filteredSpeakers.length > 0) {
		defaultSpeakerIndex = filteredSpeakers[0].id;
	} else if (supportsEmotion && safeVoiceCount > 3) {
		defaultSpeakerIndex = safeVoiceCount - 1;
	} else {
		defaultSpeakerIndex = 0;
	}

	const emotions =
		supportsEmotion &&
		Array.isArray(voicePack?.emotions) &&
		voicePack.emotions.length > 0
			? [...voicePack.emotions]
			: undefined;

	return {
		packName:
			typeof voicePack?.packName === "string" && voicePack.packName.length > 0
				? voicePack.packName
				: undefined,
		speakers: filteredSpeakers.length > 0 ? filteredSpeakers : undefined,
		emotions,
		voiceCount: safeVoiceCount,
		defaultSpeakerIndex,
	};
}

// Types for the canonical speech-atlas-index.js (vendored bytes, see VENDOR.json).
export interface SpeechAtlasEntry {
	offset: number;
	length: number;
	sha256?: string;
}
export interface SpeechAtlasIndex {
	entries: Record<string, SpeechAtlasEntry>;
}
export function validateSpeechAtlasIndex(
	index: unknown,
	atlasSize: number,
): { ok: boolean; errors: string[] };

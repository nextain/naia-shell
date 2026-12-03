// Types for the canonical speech-atlas-source.js (vendored bytes, see VENDOR.json).
export class SpeechAtlasSource {
	readonly source: Blob | string;
	rangeSupported: boolean | null;
	constructor(
		source: Blob | string,
		fetchImplementation?: typeof globalThis.fetch,
	);
	read(start: number, end: number): Promise<Blob>;
}

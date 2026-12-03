// Types for the canonical speech-browser-runtime.js (vendored bytes, see VENDOR.json).
export class SpeechVideoCache {
	constructor(options: {
		videoFactory: () => HTMLVideoElement | null;
		activateVideo?: (video: HTMLVideoElement) => void;
		urlApi: {
			createObjectURL(blob: Blob): string;
			revokeObjectURL(url: string): void;
		};
		maxEntries: number;
		maxActiveEntries: number;
		isProtected: (key: string) => boolean;
	});
	get(key: string): HTMLVideoElement | undefined;
	canLoad(key: string): boolean;
	load(key: string, blob: Blob): Promise<HTMLVideoElement>;
	dispose(): void;
}
export function drawBlendedFactorizedSpeechFrame(
	context: CanvasRenderingContext2D,
	neutralHead: unknown,
	readyLayers: Array<{ image: HTMLVideoElement; opacity: number }>,
	region: number[],
): void;
export function drawBlendedWholeHeadSpeechFrame(
	context: CanvasRenderingContext2D,
	neutralHead: unknown,
	readyLayers: Array<{ image: HTMLVideoElement; opacity: number }>,
	region: number[],
): void;

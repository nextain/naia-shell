// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createHash } from "node:crypto";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CharCardApp } from "../CharCardApp";
import { computeCrc32 } from "../card-parser";
import { createMemoryCardStorage } from "../card-store";
import { NCT_FORMAT_VERSION, type NctAudioPreset } from "../nct-package";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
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

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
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

function buildValidPcmWav(durationSec = 4): Uint8Array {
	const sampleRate = 24_000;
	const channels = 1;
	const bitsPerSample = 16;
	const blockAlign = channels * (bitsPerSample / 8);
	const byteRate = sampleRate * blockAlign;
	const dataSize = Math.round(sampleRate * durationSec) * blockAlign;

	const buf = new Uint8Array(44 + dataSize);
	const view = new DataView(buf.buffer);
	buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
	view.setUint32(4, 36 + dataSize, true);
	buf.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
	buf.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, channels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, byteRate, true);
	view.setUint16(32, blockAlign, true);
	view.setUint16(34, bitsPerSample, true);
	buf.set([0x64, 0x61, 0x74, 0x61], 36); // data
	view.setUint32(40, dataSize, true);
	return buf;
}

function buildStageNctFile(options: {
	fileName: string;
	characterName: string;
	includeEmbeddedVoiceRef: boolean;
	includeConsent: boolean;
}): File {
	const wavBytes = buildValidPcmWav(4);
	const audioPreset: NctAudioPreset = {
		voice_id: "ko-KR-SunHiNeural",
		bgm_path: "audio/default-bgm.mp3",
		bgm_volume: 0.5,
		bgm_loop: true,
		tts_mode: "zero_shot_clone",
		fallback_voice: "ko-KR-SunHiNeural",
		...(options.includeEmbeddedVoiceRef
			? {
					voice_ref_path: "audio/voice-ref.wav",
					ref_sha256: sha256Hex(wavBytes),
				}
			: {}),
		...(options.includeConsent
			? {
					consent_at: "2026-12-04T00:00:00Z",
					consent_scope: "self_voice" as const,
				}
			: {}),
	};

	const manifest = {
		format_version: NCT_FORMAT_VERSION,
		id: `theme-${options.fileName.replace(/\.nct$/, "")}`,
		name: "Starlight Stage",
		version: "1.0.0",
		entry_card: "card.json",
		avatar: {
			path: "avatar.nva",
			speech_tier: "light",
		},
		default_background: "backgrounds/default.webp",
		audio_preset: "audio/audio-preset.json",
		scenes: [
			{
				id: "lobby",
				name: "Lobby",
				background: "backgrounds/lobby.webp",
				bgm: "audio/lobby-bgm.ogg",
			},
			{
				id: "garden",
				name: "Garden",
				background: "backgrounds/garden.webp",
			},
		],
	};

	const card = {
		spec: "chara_card_v3",
		spec_version: "3.0",
		data: {
			name: options.characterName,
			description: "Stage performer character",
			first_mes: "Welcome to the stage!",
		},
	};

	const entries: Array<{ name: string; data: Uint8Array }> = [
		{ name: "manifest.json", data: encodeUtf8(JSON.stringify(manifest)) },
		{ name: "card.json", data: encodeUtf8(JSON.stringify(card)) },
		{ name: "avatar.nva", data: new Uint8Array([1, 2, 3, 4]) },
		{ name: "backgrounds/default.webp", data: new Uint8Array([10, 11]) },
		{ name: "backgrounds/lobby.webp", data: new Uint8Array([12, 13]) },
		{ name: "backgrounds/garden.webp", data: new Uint8Array([14, 15]) },
		{ name: "audio/default-bgm.mp3", data: new Uint8Array([20, 21]) },
		{ name: "audio/lobby-bgm.ogg", data: new Uint8Array([22, 23]) },
		{
			name: "audio/audio-preset.json",
			data: encodeUtf8(JSON.stringify(audioPreset)),
		},
	];

	if (options.includeEmbeddedVoiceRef) {
		entries.push({ name: "audio/voice-ref.wav", data: wavBytes });
	}

	const zipBytes = buildStoredZip(entries);
	return new File([new Uint8Array(zipBytes)], options.fileName, {
		type: "application/zip",
	});
}

describe("CharCardApp .nct stage scene switching & safe export UI", () => {
	it("initializes stage state on .nct import, switches scenes and returns to default stage without polluting naia-app:context", async () => {
		const postMessageSpy = vi.spyOn(window.parent, "postMessage");
		const storage = createMemoryCardStorage();
		render(<CharCardApp storage={storage} localeOverride="ko" />);

		await waitFor(() => {
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled();
		});

		const nctFile = buildStageNctFile({
			fileName: "starlight-consented.nct",
			characterName: "별빛 무대",
			includeEmbeddedVoiceRef: true,
			includeConsent: true,
		});
		fireEvent.change(screen.getByTestId("charcard-file-input"), {
			target: { files: [nctFile] },
		});

		await waitFor(() => {
			expect(screen.getByTestId("charcard-detail-name")).toHaveTextContent(
				"별빛 무대",
			);
		});

		const stagePanel = screen.getByTestId("charcard-nct-stage-panel");
		expect(stagePanel).toBeInTheDocument();
		expect(stagePanel.textContent).toContain("backgrounds/default.webp");
		expect(stagePanel.textContent).toContain("audio/default-bgm.mp3");
		expect(stagePanel.textContent).toContain("light");

		// Switch to Lobby scene -> background & BGM update
		const lobbyBtn = within(stagePanel).getByTestId("nct-scene-btn-lobby");
		fireEvent.click(lobbyBtn);
		expect(stagePanel.textContent).toContain("backgrounds/lobby.webp");
		expect(stagePanel.textContent).toContain("audio/lobby-bgm.ogg");
		expect(lobbyBtn).toHaveAttribute("aria-pressed", "true");

		// Optional stage context message must not pollute naia-app:context channel
		const contextCalls = postMessageSpy.mock.calls.filter(
			(call) =>
				typeof call[0] === "object" &&
				call[0] !== null &&
				(call[0] as { type?: string }).type === "naia-app:context",
		);
		expect(contextCalls).toHaveLength(0);

		// Switch to Garden scene -> background updates, BGM falls back to default
		const gardenBtn = within(stagePanel).getByTestId("nct-scene-btn-garden");
		fireEvent.click(gardenBtn);
		expect(stagePanel.textContent).toContain("backgrounds/garden.webp");
		expect(stagePanel.textContent).toContain("audio/default-bgm.mp3");

		// Return to default stage
		const defaultBtn = within(stagePanel).getByTestId("nct-scene-btn-default");
		fireEvent.click(defaultBtn);
		expect(stagePanel.textContent).toContain("backgrounds/default.webp");
		expect(stagePanel.textContent).toContain("audio/default-bgm.mp3");
		expect(defaultBtn).toHaveAttribute("aria-pressed", "true");
	});

	it("defaults nct-export-include-voice-ref to false, excludes voice-ref.wav by default, and allows opt-in when consent metadata is valid", async () => {
		const storage = createMemoryCardStorage();
		render(<CharCardApp storage={storage} localeOverride="en" />);

		await waitFor(() => {
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled();
		});

		const nctFile = buildStageNctFile({
			fileName: "starlight-export-ok.nct",
			characterName: "Starlight Performer",
			includeEmbeddedVoiceRef: true,
			includeConsent: true,
		});
		fireEvent.change(screen.getByTestId("charcard-file-input"), {
			target: { files: [nctFile] },
		});

		await waitFor(() => {
			expect(
				screen.getByTestId("charcard-nct-stage-panel"),
			).toBeInTheDocument();
		});

		const voiceRefCheckbox = screen.getByTestId(
			"nct-export-include-voice-ref",
		) as HTMLInputElement;
		expect(voiceRefCheckbox.checked).toBe(false);

		// Default export check excludes voice-ref.wav
		fireEvent.click(screen.getByTestId("nct-export-prepare-btn"));
		const statusDefault = screen.getByTestId("nct-export-status");
		expect(statusDefault.textContent).toContain("voice-ref.wav");
		expect(statusDefault.textContent?.toLowerCase()).toContain("exclud");
		expect(statusDefault.textContent).not.toContain(
			"NCT_VOICE_REF_MISSING_CONSENT",
		);

		// Opt-in with valid consent allows including voice-ref.wav
		fireEvent.click(voiceRefCheckbox);
		expect(voiceRefCheckbox.checked).toBe(true);
		fireEvent.click(screen.getByTestId("nct-export-prepare-btn"));
		const statusOptIn = screen.getByTestId("nct-export-status");
		expect(statusOptIn.textContent).toContain("voice-ref.wav");
		expect(statusOptIn.textContent?.toLowerCase()).toContain("includ");
		expect(statusOptIn.textContent).not.toContain(
			"NCT_VOICE_REF_MISSING_CONSENT",
		);
	});

	it("blocks opt-in export fail-closed with NCT_VOICE_REF_MISSING_CONSENT when consent metadata is missing", async () => {
		const storage = createMemoryCardStorage();
		render(<CharCardApp storage={storage} localeOverride="ko" />);

		await waitFor(() => {
			expect(screen.getByTestId("charcard-import-button")).not.toBeDisabled();
		});

		const nctWithoutConsent = buildStageNctFile({
			fileName: "starlight-no-consent.nct",
			characterName: "동의 미포함 캐릭터",
			includeEmbeddedVoiceRef: false,
			includeConsent: false,
		});
		fireEvent.change(screen.getByTestId("charcard-file-input"), {
			target: { files: [nctWithoutConsent] },
		});

		await waitFor(() => {
			expect(
				screen.getByTestId("charcard-nct-stage-panel"),
			).toBeInTheDocument();
		});

		const voiceRefCheckbox = screen.getByTestId(
			"nct-export-include-voice-ref",
		) as HTMLInputElement;
		expect(voiceRefCheckbox.checked).toBe(false);

		// Opt-in without consent metadata -> fail-closed block
		fireEvent.click(voiceRefCheckbox);
		expect(voiceRefCheckbox.checked).toBe(true);
		fireEvent.click(screen.getByTestId("nct-export-prepare-btn"));

		const statusBlocked = screen.getByTestId("nct-export-status");
		expect(statusBlocked.textContent).toContain(
			"NCT_VOICE_REF_MISSING_CONSENT",
		);
	});
});

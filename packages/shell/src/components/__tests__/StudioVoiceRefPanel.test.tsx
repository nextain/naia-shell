// @vitest-environment jsdom
import { createHash } from "node:crypto";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioVoiceRefDraft } from "../../lib/voice/zero-shot-clone-router";
import { StudioVoiceRefPanel } from "../StudioVoiceRefPanel";

function buildPcmWav(options?: {
	sampleRate?: number;
	channels?: number;
	bitsPerSample?: number;
	durationSec?: number;
	amplitude?: number;
}): Uint8Array {
	const sampleRate = options?.sampleRate ?? 24_000;
	const channels = options?.channels ?? 1;
	const bitsPerSample = options?.bitsPerSample ?? 16;
	const durationSec = options?.durationSec ?? 6;
	const amplitude = options?.amplitude ?? 0.25;
	const bytesPerSample = bitsPerSample / 8;
	const blockAlign = channels * bytesPerSample;
	const byteRate = sampleRate * blockAlign;
	const frameCount = Math.round(sampleRate * durationSec);
	const dataSize = frameCount * blockAlign;

	const buf = new Uint8Array(44 + dataSize);
	const view = new DataView(buf.buffer);
	buf.set([0x52, 0x49, 0x46, 0x46], 0);
	view.setUint32(4, 36 + dataSize, true);
	buf.set([0x57, 0x41, 0x56, 0x45], 8);
	buf.set([0x66, 0x6d, 0x74, 0x20], 12);
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, channels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, byteRate, true);
	view.setUint16(32, blockAlign, true);
	view.setUint16(34, bitsPerSample, true);
	buf.set([0x64, 0x61, 0x74, 0x61], 36);
	view.setUint32(40, dataSize, true);
	if (bitsPerSample === 16 && amplitude > 0) {
		for (let i = 0; i < frameCount; i++) {
			const sample = Math.max(
				-1,
				Math.min(1, Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude),
			);
			const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
			for (let ch = 0; ch < channels; ch++) {
				view.setInt16(44 + (i * channels + ch) * 2, int16, true);
			}
		}
	}
	return buf;
}

function createWavFile(bytes: Uint8Array, name = "voice-ref.wav"): File {
	const copy = new Uint8Array(bytes);
	const file = new File([copy], name, { type: "audio/wav" });
	Object.defineProperty(file, "arrayBuffer", {
		value: async () => copy.buffer,
	});
	return file;
}

describe("StudioVoiceRefPanel", () => {
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("renders with explicit inline flex styles without Tailwind and disables external share opt-in before consent", () => {
		render(<StudioVoiceRefPanel />);

		const panel = screen.getByTestId("studio-voice-ref-panel");
		expect(panel.style.display).toBe("flex");
		expect(panel.style.flexDirection).toBe("column");
		expect(panel.className).toBe("");

		const consentCheckbox = screen.getByTestId(
			"voice-ref-consent-checkbox",
		) as HTMLInputElement;
		const shareToggle = screen.getByTestId(
			"voice-ref-share-toggle",
		) as HTMLInputElement;

		expect(consentCheckbox.checked).toBe(false);
		expect(shareToggle.checked).toBe(false);
		expect(shareToggle.disabled).toBe(true);
	});

	it("displays WAV spec, duration, and SHA-256 on valid upload and builds draft only after consent is checked", async () => {
		const wav = buildPcmWav({ durationSec: 6 });
		const expectedSha256 = createHash("sha256").update(wav).digest("hex");
		const onDraftChange = vi.fn<(draft: StudioVoiceRefDraft | null) => void>();

		render(
			<StudioVoiceRefPanel
				fallbackVoice="ko-KR-SunHi:DragonHDLatestNeural"
				nowIso={() => "2026-12-04T03:00:00Z"}
				onDraftChange={onDraftChange}
			/>,
		);

		const fileInput = screen.getByTestId(
			"voice-ref-file-input",
		) as HTMLInputElement;
		fireEvent.change(fileInput, {
			target: { files: [createWavFile(wav)] },
		});

		await waitFor(() => {
			expect(screen.getByTestId("voice-ref-sha256").textContent).toBe(
				expectedSha256,
			);
		});

		const metadata = screen.getByTestId("voice-ref-metadata");
		expect(metadata.textContent).toContain("24000 Hz");
		expect(metadata.textContent).toContain("6.00");

		// Without consent, draft must remain null and share toggle remains disabled
		expect(onDraftChange).toHaveBeenLastCalledWith(null);
		const shareToggle = screen.getByTestId(
			"voice-ref-share-toggle",
		) as HTMLInputElement;
		expect(shareToggle.disabled).toBe(true);

		// Check consent -> draft is built with includeVoiceRef: false by default
		const consentCheckbox = screen.getByTestId(
			"voice-ref-consent-checkbox",
		) as HTMLInputElement;
		fireEvent.click(consentCheckbox);

		await waitFor(() => {
			const lastCall =
				onDraftChange.mock.calls[onDraftChange.mock.calls.length - 1]?.[0];
			expect(lastCall).not.toBeNull();
			expect(lastCall?.refSha256).toBe(expectedSha256);
			expect(lastCall?.includeVoiceRef).toBe(false);
			expect(lastCall?.exportPreview.excludedVoiceRef).toBe(true);
			expect(lastCall?.audioPreset.consent_at).toBe("2026-12-04T03:00:00Z");
			expect(lastCall?.audioPreset.consent_scope).toBe("self_voice");
		});

		expect(shareToggle.disabled).toBe(false);
		expect(shareToggle.checked).toBe(false);

		// Opt in to external sharing
		fireEvent.click(shareToggle);
		await waitFor(() => {
			const lastCall =
				onDraftChange.mock.calls[onDraftChange.mock.calls.length - 1]?.[0];
			expect(lastCall?.includeVoiceRef).toBe(true);
			expect(lastCall?.exportPreview.excludedVoiceRef).toBe(false);
		});

		// Unchecking consent must revoke opt-in and clear draft
		fireEvent.click(consentCheckbox);
		await waitFor(() => {
			expect(shareToggle.checked).toBe(false);
			expect(shareToggle.disabled).toBe(true);
			expect(onDraftChange).toHaveBeenLastCalledWith(null);
		});
	});

	it("shows validation alert and clears draft when an invalid WAV file is uploaded", async () => {
		const badWav = buildPcmWav({ sampleRate: 44_100, durationSec: 5 });
		const onDraftChange = vi.fn();

		render(<StudioVoiceRefPanel onDraftChange={onDraftChange} />);

		const fileInput = screen.getByTestId(
			"voice-ref-file-input",
		) as HTMLInputElement;
		fireEvent.change(fileInput, {
			target: { files: [createWavFile(badWav, "bad-44k.wav")] },
		});

		await waitFor(() => {
			const alert = screen.getByRole("alert");
			expect(alert.textContent).toContain("24000");
		});
		expect(screen.queryByTestId("voice-ref-sha256")).toBeNull();
		expect(onDraftChange).toHaveBeenLastCalledWith(null);
	});

	it("accepts .wav and .mp3, rejects silent/clipped audio, supports mic recording, and runs preview synthesis (Finding 3)", async () => {
		const validWav = buildPcmWav({ durationSec: 5, amplitude: 0.25 });
		const silentWav = buildPcmWav({ durationSec: 5, amplitude: 0 });
		const fakeRecording = {
			stop: vi.fn(() => ({
				blob: new Blob([new Uint8Array(validWav)], { type: "audio/wav" }),
				durationSeconds: 5,
			})),
			cancel: vi.fn(),
		};
		const startRecording = vi.fn().mockResolvedValue(fakeRecording);
		const fetchImpl = vi.fn(async (url: string | URL) => {
			if (String(url).endsWith("/health")) {
				return new Response("ok", { status: 200 });
			}
			return new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), {
				status: 200,
				headers: { "Content-Type": "audio/wav" },
			});
		});

		render(
			<StudioVoiceRefPanel
				startRecording={startRecording}
				fetchImpl={fetchImpl as unknown as typeof fetch}
			/>,
		);

		const fileInput = screen.getByTestId(
			"voice-ref-file-input",
		) as HTMLInputElement;
		expect(fileInput.accept).toContain(".mp3");
		expect(fileInput.accept).toContain(".wav");

		// Silent WAV rejected with alert
		fireEvent.change(fileInput, {
			target: { files: [createWavFile(silentWav, "silent.wav")] },
		});
		await waitFor(() => {
			expect(screen.getByRole("alert").textContent).toContain("무음");
		});

		// Mic recording flow
		fireEvent.click(screen.getByTestId("voice-ref-record-btn"));
		await waitFor(() => {
			expect(startRecording).toHaveBeenCalledTimes(1);
		});
		fireEvent.click(screen.getByTestId("voice-ref-record-stop-btn"));
		await waitFor(() => {
			expect(screen.getByTestId("voice-ref-sha256")).toBeTruthy();
		});

		// Preview synthesis via local VoxCPM2
		fireEvent.click(screen.getByTestId("voice-ref-preview-btn"));
		await waitFor(() => {
			expect(
				screen.getByTestId("voice-ref-preview-status").textContent,
			).toContain("로컬 VoxCPM2");
		});
	});

	it("surfaces buildStudioVoiceRefDraft failure via role=alert instead of swallowing it (Finding 5)", async () => {
		const validWav = buildPcmWav({ durationSec: 5, amplitude: 0.25 });
		const onDraftChange = vi.fn();

		render(
			<StudioVoiceRefPanel
				nowIso={() => "not-an-iso-timestamp"}
				onDraftChange={onDraftChange}
			/>,
		);

		fireEvent.change(screen.getByTestId("voice-ref-file-input"), {
			target: { files: [createWavFile(validWav)] },
		});
		await waitFor(() => {
			expect(screen.getByTestId("voice-ref-sha256")).toBeTruthy();
		});

		fireEvent.click(screen.getByTestId("voice-ref-consent-checkbox"));
		await waitFor(() => {
			expect(screen.getByRole("alert").textContent).toContain("ISO-8601");
		});
		expect(onDraftChange).toHaveBeenLastCalledWith(null);
	});

	it("renders user-facing labels without raw markdown backticks and reserves bottom padding", () => {
		render(<StudioVoiceRefPanel />);

		const panel = screen.getByTestId("studio-voice-ref-panel");
		expect(panel.textContent).not.toContain("`");

		const shareToggle = screen.getByTestId("voice-ref-share-toggle");
		const shareLabel = shareToggle.closest("label");
		expect(shareLabel?.textContent).toContain(".nct");
		expect(shareLabel?.textContent).toContain("audio/voice-ref.wav");
		expect(shareLabel?.textContent).not.toContain("`");

		expect(panel.style.boxSizing).toBe("border-box");
		expect(Number.parseFloat(panel.style.paddingBottom)).toBeGreaterThanOrEqual(
			20,
		);

		const status = screen.getByTestId("voice-ref-status");
		expect(Number.parseFloat(status.style.paddingBottom)).toBeGreaterThan(0);
	});
});

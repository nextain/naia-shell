import { type ChangeEvent, useEffect, useRef, useState } from "react";
import type {
	InspectedVoiceRefWav,
	NctVoiceConsentScope,
} from "../apps/charcard/nct-package";
import {
	type RefRecorderOptions,
	type RefRecording,
	startRefRecording,
} from "../lib/voice/ref-recorder";
import {
	DEFAULT_ZERO_SHOT_FALLBACK_VOICE,
	type StudioVoiceRefDraft,
	type VoiceRefQualityReport,
	buildStudioVoiceRefDraft,
	computeVoiceRefSha256Hex,
	normalizeVoiceRefAudioToWav24kMono,
	synthesizeZeroShotSpeech,
	uint8ToBase64,
} from "../lib/voice/zero-shot-clone-router";
import { controlFontSize, scaledFontSize } from "../lib/ui-font-scale";

const DEFAULT_PREVIEW_TEXT =
	"안녕하세요. 제로샷 레퍼런스 음성 미리듣기 테스트입니다.";

export interface StudioVoiceRefPanelProps {
	fallbackVoice?: string;
	nowIso?: () => string;
	onDraftChange?: (draft: StudioVoiceRefDraft | null) => void;
	/** Injectable mic recorder (defaults to WebKitGTK-safe `startRefRecording`). */
	startRecording?: (opts: RefRecorderOptions) => Promise<RefRecording>;
	/** Injectable Web Audio decoder for `.mp3` / resampling normalization. */
	decodeAudioData?: (ab: ArrayBuffer) => Promise<AudioBuffer>;
	/** Optional loopback VoxCPM2 base URL override for preview synthesis. */
	localBaseUrl?: string;
	/** Optional fetch override for preview synthesis. */
	fetchImpl?: typeof fetch;
	/** Optional cloud fallback synthesizer for preview when local VoxCPM2 is unavailable. */
	synthesizeCloudFallback?: (
		voice: string,
		text: string,
		signal?: AbortSignal,
	) => Promise<{ audioBase64: string; mimeType?: string }>;
}

interface LoadedVoiceRef {
	fileName: string;
	wavBytes: Uint8Array;
	wavInfo: InspectedVoiceRefWav;
	quality: VoiceRefQualityReport;
	normalized: boolean;
	refSha256: string;
}

async function readFileBytes(file: File): Promise<Uint8Array> {
	if (typeof file.arrayBuffer === "function") {
		return new Uint8Array(await file.arrayBuffer());
	}
	return new Promise<Uint8Array>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (reader.result instanceof ArrayBuffer) {
				resolve(new Uint8Array(reader.result));
			} else {
				reject(new Error("Failed to read WAV bytes"));
			}
		};
		reader.onerror = () =>
			reject(reader.error ?? new Error("FileReader error"));
		reader.readAsArrayBuffer(file);
	});
}

export function StudioVoiceRefPanel({
	fallbackVoice = DEFAULT_ZERO_SHOT_FALLBACK_VOICE,
	nowIso,
	onDraftChange,
	startRecording = startRefRecording,
	decodeAudioData,
	localBaseUrl,
	fetchImpl,
	synthesizeCloudFallback,
}: StudioVoiceRefPanelProps) {
	const [loadedRef, setLoadedRef] = useState<LoadedVoiceRef | null>(null);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const [consentConfirmed, setConsentConfirmed] = useState(false);
	const [consentScope, setConsentScope] =
		useState<NctVoiceConsentScope>("self_voice");
	const [consentAt, setConsentAt] = useState<string | null>(null);
	const [includeVoiceRef, setIncludeVoiceRef] = useState(false);
	const [isRecording, setIsRecording] = useState(false);
	const [recordingElapsedSec, setRecordingElapsedSec] = useState(0);
	const [previewText, setPreviewText] = useState(DEFAULT_PREVIEW_TEXT);
	const [previewBusy, setPreviewBusy] = useState(false);
	const [previewStatus, setPreviewStatus] = useState<string | null>(null);

	const onDraftChangeRef = useRef(onDraftChange);
	const nowIsoRef = useRef(nowIso);
	const recordingRef = useRef<RefRecording | null>(null);
	const loadSeqRef = useRef(0);
	const draftSeqRef = useRef(0);

	onDraftChangeRef.current = onDraftChange;
	nowIsoRef.current = nowIso;

	useEffect(() => {
		return () => {
			recordingRef.current?.cancel();
			recordingRef.current = null;
		};
	}, []);

	const ingestAudioBytes = async (
		bytes: Uint8Array,
		fileName: string,
		seq: number,
	) => {
		const normalized = await normalizeVoiceRefAudioToWav24kMono(bytes, {
			decodeAudioData,
		});
		if (seq !== loadSeqRef.current) return;

		if (!normalized.ok) {
			setLoadedRef(null);
			setErrorMessage(
				normalized.detail || `레퍼런스 음성 규격 오류 (${normalized.code})`,
			);
			return;
		}

		const refSha256 = await computeVoiceRefSha256Hex(normalized.wavBytes);
		if (seq !== loadSeqRef.current) return;

		setErrorMessage(null);
		setPreviewStatus(null);
		setLoadedRef({
			fileName,
			wavBytes: normalized.wavBytes,
			wavInfo: normalized.wavInfo,
			quality: normalized.quality,
			normalized: normalized.normalized,
			refSha256,
		});
	};

	const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		const seq = ++loadSeqRef.current;

		if (!file) {
			setLoadedRef(null);
			setErrorMessage(null);
			return;
		}

		void (async () => {
			try {
				const bytes = await readFileBytes(file);
				if (seq !== loadSeqRef.current) return;
				await ingestAudioBytes(bytes, file.name, seq);
			} catch (err) {
				if (seq !== loadSeqRef.current) return;
				setLoadedRef(null);
				setErrorMessage(
					err instanceof Error
						? err.message
						: "오디오 파일을 읽는 중 오류가 발생했습니다.",
				);
			}
		})();
	};

	const handleStartRecording = () => {
		setErrorMessage(null);
		setRecordingElapsedSec(0);
		void (async () => {
			try {
				const rec = await startRecording({
					maxSeconds: 15,
					onElapsed: (sec) => setRecordingElapsedSec(sec),
					onAutoStop: () => {
						handleStopRecording();
					},
				});
				recordingRef.current = rec;
				setIsRecording(true);
			} catch (err) {
				setIsRecording(false);
				setErrorMessage(
					err instanceof Error
						? `마이크 녹음 시작 실패: ${err.message}`
						: "마이크 녹음을 시작할 수 없습니다.",
				);
			}
		})();
	};

	const handleStopRecording = () => {
		const rec = recordingRef.current;
		recordingRef.current = null;
		setIsRecording(false);
		if (!rec) return;

		const seq = ++loadSeqRef.current;
		void (async () => {
			try {
				const { blob } = rec.stop();
				const bytes = new Uint8Array(await blob.arrayBuffer());
				if (seq !== loadSeqRef.current) return;
				await ingestAudioBytes(bytes, "mic-recording.wav", seq);
			} catch (err) {
				if (seq !== loadSeqRef.current) return;
				setLoadedRef(null);
				setErrorMessage(
					err instanceof Error
						? err.message
						: "녹음된 음성을 처리하는 중 오류가 발생했습니다.",
				);
			}
		})();
	};

	const handleCancelRecording = () => {
		recordingRef.current?.cancel();
		recordingRef.current = null;
		setIsRecording(false);
		setRecordingElapsedSec(0);
	};

	const handlePreviewSynthesis = () => {
		if (!loadedRef || previewBusy) return;
		const text = previewText.trim() || DEFAULT_PREVIEW_TEXT;
		setPreviewBusy(true);
		setPreviewStatus("미리듣기 합성 중...");

		void (async () => {
			try {
				const referenceAudioBase64 = uint8ToBase64(loadedRef.wavBytes);
				const result = await synthesizeZeroShotSpeech(
					{
						text,
						referenceAudioBase64,
						preset: {
							tts_mode: "zero_shot_clone",
							hasEmbeddedVoiceRef: true,
							ref_sha256: loadedRef.refSha256,
							fallback_voice: fallbackVoice,
						},
					},
					{
						probes: localBaseUrl ? { localBaseUrl } : undefined,
						fetchImpl,
						synthesizeCloudFallback:
							synthesizeCloudFallback ??
							(async () => ({
								audioBase64: "",
								mimeType: "audio/mpeg",
							})),
					},
				);

				if (result.usedTarget === "local_voxcpm2") {
					setPreviewStatus("로컬 VoxCPM2 미리듣기 합성 완료");
				} else {
					const reason =
						result.route.target === "cloud_fallback"
							? result.route.reason
							: result.route.reason;
					setPreviewStatus(
						`클라우드 폴백 미리듣기 완료 (${result.route.target === "local_voxcpm2" ? fallbackVoice : result.route.voice} · ${reason})`,
					);
				}

				if (result.audioBase64 && typeof Audio !== "undefined") {
					try {
						const audio = new Audio(
							`data:${result.mimeType};base64,${result.audioBase64}`,
						);
						void audio.play().catch(() => {});
					} catch {
						// Ignore autoplay/jsdom audio errors in headless environments
					}
				}
			} catch (err) {
				setPreviewStatus(
					`미리듣기 합성 실패: ${err instanceof Error ? err.message : String(err)}`,
				);
			} finally {
				setPreviewBusy(false);
			}
		})();
	};

	const handleConsentChange = (event: ChangeEvent<HTMLInputElement>) => {
		const checked = event.target.checked;
		setConsentConfirmed(checked);
		if (checked) {
			setConsentAt(
				nowIsoRef.current ? nowIsoRef.current() : new Date().toISOString(),
			);
		} else {
			setConsentAt(null);
			// Revoking consent always resets external sharing opt-in to false.
			setIncludeVoiceRef(false);
		}
	};

	const handleShareToggle = (event: ChangeEvent<HTMLInputElement>) => {
		if (!consentConfirmed) {
			setIncludeVoiceRef(false);
			return;
		}
		setIncludeVoiceRef(event.target.checked);
	};

	useEffect(() => {
		const seq = ++draftSeqRef.current;
		if (!loadedRef || !consentConfirmed || !consentAt) {
			onDraftChangeRef.current?.(null);
			return;
		}

		let cancelled = false;
		void buildStudioVoiceRefDraft(loadedRef.wavBytes, {
			consentConfirmed: true,
			consentScope,
			consentAt,
			fallbackVoice,
			includeVoiceRef,
		}).then((res) => {
			if (cancelled || seq !== draftSeqRef.current) return;
			if (!res.ok) {
				setErrorMessage(res.detail);
				onDraftChangeRef.current?.(null);
				return;
			}
			setErrorMessage(null);
			onDraftChangeRef.current?.(res.draft);
		});

		return () => {
			cancelled = true;
		};
	}, [
		loadedRef,
		consentConfirmed,
		consentScope,
		consentAt,
		fallbackVoice,
		includeVoiceRef,
	]);

	const statusText = errorMessage
		? "WAV 규격 검증 실패"
		: !loadedRef
			? "5~10초 24kHz mono PCM WAV 파일을 선택하세요."
			: !consentConfirmed
				? "권리 동의 체크 후 레퍼런스 음성을 등록할 수 있습니다."
				: includeVoiceRef
					? "레퍼런스 음성 준비 완료 (외부 .nct 공유 시 옵트인 포함)"
					: "레퍼런스 음성 준비 완료 (외부 .nct 공유 시 기본 제외)";

	return (
		<section
			data-testid="studio-voice-ref-panel"
			style={{
				display: "flex",
				flexDirection: "column",
				gap: "12px",
				padding: "16px 16px 20px",
				borderRadius: "10px",
				border: "1px solid rgba(148, 163, 184, 0.35)",
				backgroundColor: "rgba(15, 23, 42, 0.72)",
				color: "#e2e8f0",
				fontSize: scaledFontSize(13),
				lineHeight: 1.5,
				boxSizing: "border-box",
				width: "100%",
			}}
		>
			<div
				style={{
					display: "flex",
					flexDirection: "column",
					gap: "4px",
				}}
			>
				<strong style={{ fontSize: scaledFontSize(14), fontWeight: 600 }}>
					제로샷 레퍼런스 음성 설정
				</strong>
				<span style={{ fontSize: scaledFontSize(12), color: "#94a3b8" }}>
					권장 5~10초 (허용 3~15초) · 24kHz mono PCM WAV · 최대 2 MiB
				</span>
			</div>

			<div
				style={{
					display: "flex",
					flexDirection: "column",
					gap: "6px",
				}}
			>
				<label
					htmlFor="studio-voice-ref-file-input"
					style={{ fontWeight: 500 }}
				>
					레퍼런스 음성 업로드 (.wav / .mp3 · 자동 24kHz mono 정규화)
				</label>
				<input
					id="studio-voice-ref-file-input"
					data-testid="voice-ref-file-input"
					type="file"
					accept=".wav,.mp3,audio/wav,audio/mpeg"
					onChange={handleFileChange}
					style={{
						fontSize: controlFontSize(12),
						color: "#e2e8f0",
					}}
				/>
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: "8px",
						flexWrap: "wrap",
					}}
				>
					{!isRecording ? (
						<button data-track-id="web.studio-voice-ref-panel.voice-ref-record-btn"
							type="button"
							data-testid="voice-ref-record-btn"
							onClick={handleStartRecording}
							style={{
								padding: "5px 10px",
								borderRadius: "6px",
								border: "1px solid rgba(148, 163, 184, 0.45)",
								backgroundColor: "#1e293b",
								color: "#e2e8f0",
								fontSize: controlFontSize(12),
								cursor: "pointer",
							}}
						>
							🎙️ 마이크 녹음 시작 (5~10초 권장)
						</button>
					) : (
						<>
							<button data-track-id="web.studio-voice-ref-panel.voice-ref-record-stop-btn"
								type="button"
								data-testid="voice-ref-record-stop-btn"
								onClick={handleStopRecording}
								style={{
									padding: "5px 10px",
									borderRadius: "6px",
									border: "1px solid rgba(248, 113, 113, 0.7)",
									backgroundColor: "rgba(153, 27, 27, 0.75)",
									color: "#fecaca",
									fontSize: controlFontSize(12),
									cursor: "pointer",
								}}
							>
								⏹ 녹음 중지 ({recordingElapsedSec.toFixed(1)}초)
							</button>
							<button data-track-id="web.studio-voice-ref-panel.voice-ref-record-cancel-btn"
								type="button"
								data-testid="voice-ref-record-cancel-btn"
								onClick={handleCancelRecording}
								style={{
									padding: "5px 10px",
									borderRadius: "6px",
									border: "1px solid rgba(148, 163, 184, 0.35)",
									backgroundColor: "transparent",
									color: "#cbd5e1",
									fontSize: controlFontSize(12),
									cursor: "pointer",
								}}
							>
								취소
							</button>
						</>
					)}
				</div>
			</div>

			{errorMessage ? (
				<div
					role="alert"
					data-testid="voice-ref-error"
					style={{
						padding: "8px 10px",
						borderRadius: "6px",
						border: "1px solid rgba(248, 113, 113, 0.6)",
						backgroundColor: "rgba(127, 29, 29, 0.35)",
						color: "#fecaca",
						fontSize: scaledFontSize(12),
					}}
				>
					{errorMessage}
				</div>
			) : null}

			{loadedRef ? (
				<div
					data-testid="voice-ref-metadata"
					style={{
						display: "flex",
						flexDirection: "column",
						gap: "4px",
						padding: "10px 12px",
						borderRadius: "8px",
						backgroundColor: "rgba(30, 41, 59, 0.75)",
						border: "1px solid rgba(148, 163, 184, 0.25)",
						fontSize: scaledFontSize(12),
					}}
				>
					<div>파일: {loadedRef.fileName}</div>
					<div>
						규격: {loadedRef.wavInfo.sampleRate} Hz ·{" "}
						{loadedRef.wavInfo.channels}ch (mono) ·{" "}
						{loadedRef.wavInfo.bitsPerSample}-bit PCM
					</div>
					<div>
						길이: {loadedRef.wavInfo.durationSec.toFixed(2)}초 (
						{loadedRef.wavBytes.byteLength.toLocaleString()} bytes)
					</div>
					<div style={{ wordBreak: "break-all" }}>
						SHA-256:{" "}
						<code
							data-testid="voice-ref-sha256"
							style={{
								fontFamily: "monospace",
								fontSize: scaledFontSize(11),
								color: "#93c5fd",
							}}
						>
							{loadedRef.refSha256}
						</code>
					</div>
					<div style={{ color: "#86efac" }}>
						품질 검증 통과 · 무음{" "}
						{Math.round(loadedRef.quality.silenceRatio * 100)}% · 클리핑{" "}
						{(loadedRef.quality.clippedRatio * 100).toFixed(1)}%
						{loadedRef.normalized ? " · 24kHz mono 자동 정규화됨" : ""}
					</div>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: "6px",
							marginTop: "4px",
							flexWrap: "wrap",
						}}
					>
						<input
							type="text"
							data-testid="voice-ref-preview-input"
							value={previewText}
							onChange={(e) => setPreviewText(e.target.value)}
							aria-label="미리듣기 테스트 문장"
							style={{
								flex: "1 1 180px",
								padding: "4px 8px",
								borderRadius: "6px",
								border: "1px solid rgba(148, 163, 184, 0.35)",
								backgroundColor: "#0f172a",
								color: "#e2e8f0",
								fontSize: controlFontSize(12),
							}}
						/>
						<button data-track-id="web.studio-voice-ref-panel.voice-ref-preview-btn"
							type="button"
							data-testid="voice-ref-preview-btn"
							disabled={previewBusy}
							onClick={handlePreviewSynthesis}
							style={{
								padding: "5px 10px",
								borderRadius: "6px",
								border: "1px solid rgba(96, 165, 250, 0.6)",
								backgroundColor: "rgba(30, 58, 138, 0.6)",
								color: "#dbeafe",
								fontSize: controlFontSize(12),
								cursor: previewBusy ? "wait" : "pointer",
							}}
						>
							{previewBusy ? "합성 중..." : "▶ 미리듣기 합성"}
						</button>
					</div>
					{previewStatus ? (
						<div
							data-testid="voice-ref-preview-status"
							style={{ fontSize: scaledFontSize(11), color: "#bfdbfe" }}
						>
							{previewStatus}
						</div>
					) : null}
				</div>
			) : null}

			<div
				style={{
					display: "flex",
					flexDirection: "column",
					gap: "8px",
					padding: "10px 12px",
					borderRadius: "8px",
					border: "1px solid rgba(148, 163, 184, 0.25)",
					backgroundColor: "rgba(15, 23, 42, 0.45)",
				}}
			>
				<label
					htmlFor="studio-voice-ref-consent-scope"
					style={{
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						gap: "8px",
						fontSize: scaledFontSize(12),
					}}
				>
					<span>권리 범위</span>
					<select
						id="studio-voice-ref-consent-scope"
						data-testid="voice-ref-consent-scope"
						value={consentScope}
						onChange={(e) =>
							setConsentScope(e.target.value as NctVoiceConsentScope)
						}
						style={{
							padding: "4px 8px",
							borderRadius: "6px",
							border: "1px solid rgba(148, 163, 184, 0.4)",
							backgroundColor: "#0f172a",
							color: "#e2e8f0",
							fontSize: controlFontSize(12),
						}}
					>
						<option value="self_voice">본인 음성 (self_voice)</option>
						<option value="authorized_third_party">
							권리자 허락 음성 (authorized_third_party)
						</option>
					</select>
				</label>

				<label
					style={{
						display: "flex",
						alignItems: "flex-start",
						gap: "8px",
						cursor: "pointer",
						fontSize: scaledFontSize(12),
					}}
				>
					<input
						data-testid="voice-ref-consent-checkbox"
						type="checkbox"
						data-ui-control="switch"
						checked={consentConfirmed}
						onChange={handleConsentChange}
						style={{ marginTop: "2px", flexShrink: 0 }}
					/>
					<span>
						본인 음성 또는 적법한 권리 보유를 확인하며, 무단 음성 복제에
						사용하지 않습니다.
					</span>
				</label>

				<label
					style={{
						display: "flex",
						alignItems: "flex-start",
						gap: "8px",
						cursor: consentConfirmed ? "pointer" : "not-allowed",
						opacity: consentConfirmed ? 1 : 0.55,
						fontSize: scaledFontSize(12),
					}}
				>
					<input
						data-testid="voice-ref-share-toggle"
						type="checkbox"
						data-ui-control="switch"
						checked={includeVoiceRef}
						disabled={!consentConfirmed}
						onChange={handleShareToggle}
						style={{ marginTop: "2px", flexShrink: 0 }}
					/>
					<span>
						외부 .nct 공유 시 audio/voice-ref.wav 포함 (기본 제외 · 권리 동의 후
						옵트인 가능)
					</span>
				</label>
			</div>

			<output
				data-testid="voice-ref-status"
				style={{
					display: "block",
					paddingBottom: "4px",
					fontSize: scaledFontSize(12),
					lineHeight: 1.5,
					color: errorMessage ? "#fca5a5" : "#cbd5e1",
				}}
			>
				{statusText}
			</output>
		</section>
	);
}

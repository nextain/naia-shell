import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { Logger } from "../lib/logger";
import {
	ALLOWED_AUDIO_EXTENSIONS,
	ALLOWED_DOCUMENT_EXTENSIONS,
	ALLOWED_IMAGE_EXTENSIONS,
	ALLOWED_VIDEO_EXTENSIONS,
	type AttachmentKind,
	type AttachmentTransportMode,
	MAX_ATTACHMENT_BYTES,
	MAX_WSS_RELAY_ATTACHMENT_BYTES,
	classifyAttachmentKind,
	validateAttachmentForUpload,
} from "../lib/web-runtime/master-attachments-client";
import "./MasterBridgeAndVisionUi.css";

export const MULTIMODAL_ACCEPT_ATTR = [
	...ALLOWED_IMAGE_EXTENSIONS,
	...ALLOWED_VIDEO_EXTENSIONS,
	...ALLOWED_AUDIO_EXTENSIONS,
	...ALLOWED_DOCUMENT_EXTENSIONS,
]
	.map((ext) => `.${ext}`)
	.join(",");

export interface PendingMultimodalAttachment {
	id: string;
	file: File;
	name: string;
	size: number;
	mime: string;
	kind: AttachmentKind;
	previewUrl?: string;
}

export interface MultimodalAttachmentBarProps {
	attachments: readonly PendingMultimodalAttachment[];
	onAddAttachments: (added: PendingMultimodalAttachment[]) => void;
	onRemoveAttachment: (id: string) => void;
	transportMode?: AttachmentTransportMode;
	maxBytes?: number;
	disabled?: boolean;
	/** Hide the attach trigger button when the parent provides its own trigger. */
	hideAttachButton?: boolean;
	/** Optional external validation error message (e.g. from composer paste/drop/picker). */
	errorMessage?: string | null;
	/** Called when the user dismisses the external validation error. */
	onDismissError?: () => void;
}

export function formatAttachmentSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
	if (bytes < 1024) return `${Math.floor(bytes)} B`;
	if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)} KB`;
	}
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function resolveEffectiveLimitBytes(
	transportMode: AttachmentTransportMode,
	maxBytes?: number,
): number {
	const ceiling =
		transportMode === "relay"
			? MAX_WSS_RELAY_ATTACHMENT_BYTES
			: MAX_ATTACHMENT_BYTES;
	if (
		typeof maxBytes === "number" &&
		Number.isFinite(maxBytes) &&
		maxBytes > 0
	) {
		return Math.min(ceiling, Math.floor(maxBytes));
	}
	return ceiling;
}

function getKindLabel(kind: AttachmentKind): string {
	switch (kind) {
		case "image":
			return t("multimodalAttachment.kindImage");
		case "video":
			return t("multimodalAttachment.kindVideo");
		case "audio":
			return t("multimodalAttachment.kindAudio");
		default:
			return t("multimodalAttachment.kindFile");
	}
}

function safeCreateObjectUrl(file: File): string | undefined {
	try {
		if (
			typeof URL !== "undefined" &&
			typeof URL.createObjectURL === "function"
		) {
			return URL.createObjectURL(file);
		}
	} catch {
		// Ignore environments without object URL support (e.g. minimal jsdom).
	}
	return undefined;
}

function safeRevokeObjectUrl(url?: string): void {
	if (!url) return;
	try {
		if (
			typeof URL !== "undefined" &&
			typeof URL.revokeObjectURL === "function"
		) {
			URL.revokeObjectURL(url);
		}
	} catch {
		// Ignore cleanup errors.
	}
}

async function readFileBytesBounded(
	file: File,
	effectiveLimit: number,
): Promise<{ bytes: Uint8Array; syntheticOversize: boolean }> {
	if (typeof file.size === "number" && file.size > effectiveLimit) {
		// Avoid allocating tens of megabytes in memory just to fail size validation.
		return { bytes: new Uint8Array(0), syntheticOversize: true };
	}
	if (typeof file.arrayBuffer === "function") {
		const buf = await file.arrayBuffer();
		return { bytes: new Uint8Array(buf), syntheticOversize: false };
	}
	// Fallback for minimal File mocks without .arrayBuffer()
	const fallbackLen =
		typeof file.size === "number" && file.size > 0
			? Math.min(file.size, effectiveLimit)
			: 0;
	return { bytes: new Uint8Array(fallbackLen), syntheticOversize: false };
}

export function MultimodalAttachmentBar({
	attachments,
	onAddAttachments,
	onRemoveAttachment,
	transportMode = "http",
	maxBytes,
	disabled = false,
	hideAttachButton = false,
	errorMessage = null,
	onDismissError,
}: MultimodalAttachmentBarProps) {
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const createdUrlsRef = useRef<Set<string>>(new Set());
	const [validationError, setValidationError] = useState<string | null>(null);
	const activeError = errorMessage || validationError;

	useEffect(() => {
		const urls = createdUrlsRef.current;
		return () => {
			for (const url of urls) {
				safeRevokeObjectUrl(url);
			}
			urls.clear();
		};
	}, []);

	const handleRemove = (item: PendingMultimodalAttachment) => {
		if (item.previewUrl && createdUrlsRef.current.has(item.previewUrl)) {
			safeRevokeObjectUrl(item.previewUrl);
			createdUrlsRef.current.delete(item.previewUrl);
		}
		Logger.debug("MultimodalAttachmentBar", "attachment removed", {
			kind: item.kind,
		});
		onRemoveAttachment(item.id);
	};

	const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
		const selected = Array.from(e.target.files ?? []);
		// Reset input so re-selecting the same file triggers onChange.
		e.target.value = "";
		if (selected.length === 0) return;

		const effectiveLimit = resolveEffectiveLimitBytes(transportMode, maxBytes);
		const accepted: PendingMultimodalAttachment[] = [];
		const errors: string[] = [];

		for (const file of selected) {
			// Step 1: fast fail-closed filename/extension validation before reading payload.
			const nameCheck = validateAttachmentForUpload({
				name: file.name,
				bytes: new Uint8Array([1]),
				transportMode,
				maxBytes,
			});
			if (!nameCheck.ok) {
				Logger.debug("MultimodalAttachmentBar", "attachment blocked by name", {
					code: nameCheck.code,
				});
				if (
					nameCheck.code === "dangerous_extension" ||
					nameCheck.code === "unsupported_extension"
				) {
					errors.push(
						t("multimodalAttachment.errorBlockedExt", { name: file.name }),
					);
				} else {
					errors.push(
						t("multimodalAttachment.errorInvalid", {
							name: file.name,
							reason: nameCheck.reason,
						}),
					);
				}
				continue;
			}

			// Step 2: payload & transport-limit validation via M1/M2 contract.
			const { bytes, syntheticOversize } = await readFileBytesBounded(
				file,
				effectiveLimit,
			);
			if (syntheticOversize) {
				Logger.debug("MultimodalAttachmentBar", "attachment blocked by size", {
					size: file.size,
					limit: effectiveLimit,
					transportMode,
				});
				errors.push(
					t("multimodalAttachment.errorTooLarge", {
						name: file.name,
						limit: formatAttachmentSize(effectiveLimit),
					}),
				);
				continue;
			}

			const fullCheck = validateAttachmentForUpload({
				name: file.name,
				bytes,
				transportMode,
				maxBytes,
			});
			if (!fullCheck.ok) {
				Logger.debug("MultimodalAttachmentBar", "attachment validation failed", {
					code: fullCheck.code,
				});
				if (fullCheck.code === "file_too_large") {
					errors.push(
						t("multimodalAttachment.errorTooLarge", {
							name: file.name,
							limit: formatAttachmentSize(effectiveLimit),
						}),
					);
				} else if (
					fullCheck.code === "dangerous_extension" ||
					fullCheck.code === "unsupported_extension"
				) {
					errors.push(
						t("multimodalAttachment.errorBlockedExt", { name: file.name }),
					);
				} else {
					errors.push(
						t("multimodalAttachment.errorInvalid", {
							name: file.name,
							reason: fullCheck.reason,
						}),
					);
				}
				continue;
			}

			const kind = classifyAttachmentKind(fullCheck.extension);
			const previewUrl =
				kind === "image" ? safeCreateObjectUrl(file) : undefined;
			if (previewUrl) {
				createdUrlsRef.current.add(previewUrl);
			}
			accepted.push({
				id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
				file,
				name: fullCheck.name,
				size: fullCheck.size,
				mime: fullCheck.inferredMime,
				kind,
				previewUrl,
			});
		}

		if (errors.length > 0) {
			setValidationError(errors[0]);
		} else {
			setValidationError(null);
		}

		if (accepted.length > 0) {
			Logger.debug("MultimodalAttachmentBar", "attachments accepted", {
				count: accepted.length,
			});
			onAddAttachments(accepted);
		}
	};

	return (
		<div
			className="naia-mm-bar"
			data-testid="multimodal-attachment-bar"
			data-transport-mode={transportMode}
		>
			<input
				ref={fileInputRef}
				type="file"
				multiple
				accept={MULTIMODAL_ACCEPT_ATTR}
				disabled={disabled}
				aria-label={t("multimodalAttachment.attachButton")}
				data-testid="multimodal-attachment-input"
				style={{ display: "none" }}
				onChange={(e) => void handleFileChange(e)}
			/>

			{activeError && (
				<div
					className="naia-b3-alert naia-b3-alert--error"
					role="alert"
					data-testid="multimodal-attachment-error"
				>
					<span>{activeError}</span>
					<button
						type="button"
						className="naia-mm-remove-btn"
						data-testid="multimodal-error-dismiss-btn"
						data-track-id="web.chat.dismiss-attachment-error"
						aria-label={t("multimodalAttachment.dismissError")}
						onClick={() => {
							setValidationError(null);
							onDismissError?.();
						}}
					>
						×
					</button>
				</div>
			)}

			{attachments.length > 0 && (
				<div
					className="naia-mm-list"
					data-testid="multimodal-attachment-preview-list"
				>
					{attachments.map((item) => {
						const kindLabel = getKindLabel(item.kind);
						return (
							<div
								key={item.id}
								className="naia-mm-item"
								data-testid={`multimodal-chip-${item.id}`}
								data-attachment-kind={item.kind}
							>
								{item.kind === "image" && item.previewUrl ? (
									<img
										className="naia-mm-thumb"
										src={item.previewUrl}
										alt={item.name}
										data-testid={`multimodal-thumb-${item.id}`}
									/>
								) : (
									<span
										className="naia-mm-kind-pill"
										data-testid={`multimodal-kind-${item.id}`}
									>
										{kindLabel}
									</span>
								)}
								<div className="naia-mm-item-meta">
									<span className="naia-mm-filename" title={item.name}>
										{item.name}
									</span>
									<span className="naia-mm-filesize">
										{formatAttachmentSize(item.size)}
									</span>
								</div>
								<button
									type="button"
									className="naia-mm-remove-btn"
									disabled={disabled}
									data-testid={`multimodal-remove-${item.id}`}
									data-track-id="web.chat.remove-multimodal"
									aria-label={t("multimodalAttachment.removeButton", {
										name: item.name,
									})}
									onClick={() => handleRemove(item)}
								>
									×
								</button>
							</div>
						);
					})}
				</div>
			)}

			{!hideAttachButton && (
				<div className="naia-mm-toolbar">
					<button
						type="button"
						className="naia-b3-btn"
						disabled={disabled}
						data-testid="multimodal-attach-btn"
						data-track-id="web.chat.attach-multimodal"
						onClick={() => fileInputRef.current?.click()}
					>
						+ {t("multimodalAttachment.attachButton")}
					</button>
				</div>
			)}
		</div>
	);
}

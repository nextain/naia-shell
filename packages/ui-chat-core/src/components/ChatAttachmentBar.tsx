import type { ChatCoreFeatures, ChatTurnAttachment } from "../types.js";

export interface ChatAttachmentBarProps {
	attachments: readonly ChatTurnAttachment[];
	features: Pick<ChatCoreFeatures, "attachmentsEnabled">;
	onRemoveAttachment?: (attachmentId: string) => void;
}

function formatByteLength(byteLength: number): string {
	if (!Number.isFinite(byteLength) || byteLength < 0) {
		return "0 B";
	}
	if (byteLength < 1024) {
		return `${Math.round(byteLength)} B`;
	}
	if (byteLength < 1024 * 1024) {
		return `${(byteLength / 1024).toFixed(1)} KB`;
	}
	return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`;
}

export function ChatAttachmentBar({
	attachments,
	features,
	onRemoveAttachment,
}: ChatAttachmentBarProps) {
	if (!features.attachmentsEnabled || attachments.length === 0) {
		return null;
	}

	return (
		<div
			data-testid="chat-attachment-bar"
			role="list"
			aria-label="Attachments"
		>
			{attachments.map((att) => (
				<div
					key={att.id}
					role="listitem"
					data-testid="chat-attachment-chip"
					data-attachment-id={att.id}
				>
					<span data-testid="chat-attachment-name">{att.name}</span>
					<span data-testid="chat-attachment-mime"> ({att.mimeType})</span>
					<span data-testid="chat-attachment-size">
						{" "}
						{formatByteLength(att.byteLength)}
					</span>
					{att.docKey ? (
						<span data-testid="chat-attachment-dockey"> [{att.docKey}]</span>
					) : null}
					{onRemoveAttachment ? (
						<button
							type="button"
							aria-label={`Remove ${att.name}`}
							data-testid={`chat-attachment-remove-${att.id}`}
							data-track-id="chat_core.attachment.remove"
							onClick={() => onRemoveAttachment(att.id)}
						>
							Remove
						</button>
					) : null}
				</div>
			))}
		</div>
	);
}

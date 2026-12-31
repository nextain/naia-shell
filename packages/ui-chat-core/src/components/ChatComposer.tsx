import { type FormEvent, type KeyboardEvent, useState } from "react";
import { evaluateDlpGuards } from "../dlp-policy.js";
import type { ChatCoreFeatures, ChatDlpPolicy } from "../types.js";

export interface ChatComposerProps {
	features: Pick<ChatCoreFeatures, "voiceEnabled">;
	dlpPolicy?: ChatDlpPolicy;
	isStreaming?: boolean;
	disabled?: boolean;
	placeholder?: string;
	onSend: (text: string) => void;
	onCancel?: () => void;
	onVoiceToggle?: (active: boolean) => void;
}

export function ChatComposer({
	features,
	dlpPolicy,
	isStreaming = false,
	disabled = false,
	placeholder = "Type a message...",
	onSend,
	onCancel,
	onVoiceToggle,
}: ChatComposerProps) {
	const [draft, setDraft] = useState("");
	const [voiceActive, setVoiceActive] = useState(false);

	const dlpGuards = evaluateDlpGuards(dlpPolicy, {
		voiceEnabled: features.voiceEnabled,
		attachmentsEnabled: false,
		approvalCardsEnabled: false,
	});

	const submitDraft = () => {
		const trimmed = draft.trim();
		if (trimmed.length === 0 || disabled || isStreaming) {
			return;
		}
		setDraft("");
		onSend(trimmed);
	};

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		submitDraft();
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			submitDraft();
		}
	};

	const handleVoiceClick = () => {
		const next = !voiceActive;
		setVoiceActive(next);
		onVoiceToggle?.(next);
	};

	return (
		<form data-testid="chat-composer" onSubmit={handleSubmit}>
			<textarea
				aria-label="Chat message"
				data-testid="chat-composer-input"
				value={draft}
				disabled={disabled}
				placeholder={placeholder}
				rows={2}
				onChange={(e) => setDraft(e.target.value)}
				onKeyDown={handleKeyDown}
			/>
			<div>
				{dlpGuards.voiceEnabled ? (
					<button
						type="button"
						aria-pressed={voiceActive}
						data-testid="chat-voice-button"
						data-track-id="chat_core.composer.voice_toggle"
						onClick={handleVoiceClick}
					>
						{voiceActive ? "Stop Voice" : "Voice"}
					</button>
				) : null}

				{isStreaming ? (
					<button
						type="button"
						data-testid="chat-composer-cancel"
						data-track-id="chat_core.composer.cancel"
						onClick={() => onCancel?.()}
					>
						Cancel
					</button>
				) : (
					<button
						type="submit"
						disabled={disabled || draft.trim().length === 0}
						data-testid="chat-composer-send"
						data-track-id="chat_core.composer.send"
					>
						Send
					</button>
				)}
			</div>
		</form>
	);
}

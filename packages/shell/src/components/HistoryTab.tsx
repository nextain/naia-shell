import { useEffect, useState } from "react";
import { ShellIcon } from "./ShellIcon";
import { subscribeLocalBridgeWebFs } from "../lib/web-runtime/web-fs";
import {
	type ConversationSession,
	deleteConversation,
	getConversationHistory,
	listConversations,
} from "../lib/conversation-store";
import { t } from "../lib/i18n";
import { Logger } from "../lib/logger";
import { useChatStore } from "../stores/chat";

function formatDate(timestamp: number): string {
	const d = new Date(timestamp);
	return d.toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

function isLegacyChannelSession(key: string): boolean {
	return (
		/^discord:(?:dm|channel):\d+$/.test(key) ||
		/^agent:[^:]+:discord:direct:/.test(key)
	);
}

export function HistoryTab({ onLoadSession }: { onLoadSession: () => void }) {
	const [sessions, setSessions] = useState<ConversationSession[]>([]);
	const [isLoading, setIsLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	// 로컬 대화 transcript는 localSessionId(chat-<ts>-<rand>)를 키로 식별한다.
	const currentSessionId = useChatStore((s) => s.localSessionId);

	useEffect(() => {
		loadSessions();
		// The conversation store follows the active fs: reload on switch.
		return subscribeLocalBridgeWebFs(() => {
			void loadSessions();
		});
	}, []);

	async function loadSessions() {
		setIsLoading(true);
		setLoadError(null);
		try {
			const result = await listConversations();
			// #610: drop legacy Discord channel sessions from the product history list.
			setSessions(result.filter((s) => !isLegacyChannelSession(s.key)));
		} catch (err) {
			Logger.warn("HistoryTab", "Failed to load sessions", {
				error: String(err),
			});
			setLoadError(String(err));
		} finally {
			setIsLoading(false);
		}
	}

	async function handleLoadSession(key: string) {
		if (key === currentSessionId) return;
		try {
			const messages = await getConversationHistory(key);
			const store = useChatStore.getState();
			store.newConversation();
			store.setLocalSessionId(key);
			store.setSessionId("agent:main:main");
			store.setMessages(messages);
			onLoadSession();
		} catch (err) {
			Logger.warn("HistoryTab", "Failed to load session", {
				error: String(err),
			});
		}
	}

	async function handleDeleteSession(key: string) {
		if (!window.confirm(t("history.deleteConfirm"))) return;
		try {
			const ok = await deleteConversation(key);
			if (!ok) return;
			useChatStore.getState().deleteSessionOverlay(key);
			setSessions((prev) => prev.filter((s) => s.key !== key));
			if (key === currentSessionId) {
				const store = useChatStore.getState();
				store.newConversation();
				store.setSessionId("agent:main:main");
			}
		} catch (err) {
			Logger.warn("HistoryTab", "Failed to delete session", {
				error: String(err),
			});
		}
	}

	if (isLoading) {
		return <div className="history-tab-loading">{t("progress.loading")}</div>;
	}

	if (loadError) {
		return (
			<div className="history-tab-error">
				<span>{t("history.agentUnreachable")}</span>
				<button type="button" className="history-retry-btn" data-usage-event="history-tab.button-1.click" onClick={() => void loadSessions()}>
					{t("common.retry")}
				</button>
			</div>
		);
	}

	if (sessions.length === 0) {
		return <div className="history-tab-empty">{t("history.empty")}</div>;
	}

	return (
		<div className="history-tab">
			<div className="history-list">
				{sessions.map((s) => {
					return (
						<div
							key={s.key}
							className={`history-item${s.key === currentSessionId ? " current" : ""}`}
						>
							<button
								type="button"
								className="history-item-main"
								data-usage-event="history-tab.handle-load-session-2.click"
								onClick={() => handleLoadSession(s.key)}
							>
								<span className="history-item-title">
									{s.label || t("history.untitled")}
									{s.key === currentSessionId && (
										<span className="history-current-badge">
											{t("history.current")}
										</span>
									)}
								</span>
								<span className="history-item-meta">
									{formatDate(s.updatedAt || s.createdAt)} · {s.messageCount}{" "}
									{t("history.messages")}
								</span>
							</button>
							<button
								type="button"
								className="history-delete-btn"
								data-usage-event="history-tab.handle-delete-session-3.click"
								onClick={() => handleDeleteSession(s.key)}
								title={t("history.delete")}
							>
								<ShellIcon name="close" size={14} />
							</button>
						</div>
					);
				})}
			</div>
		</div>
	);
}

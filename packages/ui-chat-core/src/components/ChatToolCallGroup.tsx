import { useState } from "react";
import type { ChatToolCallState } from "../types.js";

export interface ChatToolCallGroupProps {
	toolCalls: readonly ChatToolCallState[];
	defaultExpanded?: boolean;
}

function resolveGroupStatus(
	toolCalls: readonly ChatToolCallState[],
): "running" | "failed" | "succeeded" {
	if (toolCalls.some((c) => c.status === "running")) {
		return "running";
	}
	if (toolCalls.some((c) => c.status === "failed")) {
		return "failed";
	}
	return "succeeded";
}

export function ChatToolCallGroup({
	toolCalls,
	defaultExpanded = false,
}: ChatToolCallGroupProps) {
	const [expanded, setExpanded] = useState(defaultExpanded);

	if (toolCalls.length === 0) {
		return null;
	}

	const groupStatus = resolveGroupStatus(toolCalls);
	const countLabel = `${toolCalls.length} tool ${toolCalls.length === 1 ? "call" : "calls"}`;

	return (
		<div
			data-testid="chat-tool-call-group"
			data-status={groupStatus}
			data-expanded={expanded ? "true" : "false"}
		>
			<button
				type="button"
				aria-expanded={expanded}
				data-testid="chat-tool-call-group-toggle"
				data-track-id="chat_core.tool_group.toggle"
				onClick={() => setExpanded((prev) => !prev)}
			>
				<span>{countLabel}</span>
				<span> ({groupStatus})</span>
			</button>
			{expanded ? (
				<ul data-testid="chat-tool-call-list">
					{toolCalls.map((call) => (
						<li
							key={call.callId}
							data-testid="chat-tool-call-item"
							data-call-id={call.callId}
							data-status={call.status}
						>
							<strong>{call.name}</strong>
							<span> [{call.status}]</span>
							{call.summary ? <p>{call.summary}</p> : null}
							{call.resultSummary ? <p>{call.resultSummary}</p> : null}
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}

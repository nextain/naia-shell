import type { WebFs } from "../../lib/web-runtime/web-fs";
import {
	type AxFileScope,
	type AxScheduleKind,
	type AxScheduleRepeat,
	type AxScheduleStatus,
	completeScheduleItem,
	listAxFiles,
	listScheduleItems,
	readAxDoc,
	readAxFileBytes,
	saveAxHwpxSubmission,
	upsertScheduleItem,
	writeAxDoc,
} from "./ax-store";
import { detectAxHwpKind, extractAxHwpDocument } from "./ax-hwp";

export {
	AX_DASHBOARD_TOOLS,
	AX_TOOL_NAMES,
	type AxToolDescriptor,
	type AxToolName,
} from "./ax-tool-specs";

export async function executeAxTool(
	toolName: string,
	args: Record<string, unknown>,
	deps?: { fs?: WebFs; clock?: () => Date },
): Promise<{ output: string; isError?: boolean }> {
	const fs = deps?.fs;
	const now = deps?.clock ? deps.clock() : new Date();

	try {
		switch (toolName) {
			case "skill_ax_schedule_list": {
				const scope =
					args.scope === "today" || args.scope === "week" ? args.scope : "all";
				const status =
					args.status === "todo" ||
					args.status === "doing" ||
					args.status === "done"
						? (args.status as AxScheduleStatus)
						: undefined;
				const kind =
					args.kind === "schedule" ||
					args.kind === "task" ||
					args.kind === "routine"
						? (args.kind as AxScheduleKind)
						: undefined;
				const docPath =
					typeof args.docPath === "string" ? args.docPath : undefined;
				const items = await listScheduleItems(
					{ scope, status, kind, docPath, now },
					fs,
				);
				return { output: JSON.stringify({ count: items.length, items }, null, 2) };
			}
			case "skill_ax_schedule_upsert": {
				if (typeof args.title !== "string" || typeof args.start !== "string") {
					return {
						output: "Error: title and start are required strings",
						isError: true,
					};
				}
				const item = await upsertScheduleItem(
					{
						id: typeof args.id === "string" ? args.id : undefined,
						title: args.title,
						start: args.start,
						end: typeof args.end === "string" ? args.end : undefined,
						allDay: typeof args.allDay === "boolean" ? args.allDay : undefined,
						kind:
							args.kind === "schedule" ||
							args.kind === "task" ||
							args.kind === "routine"
								? (args.kind as AxScheduleKind)
								: undefined,
						status:
							args.status === "todo" ||
							args.status === "doing" ||
							args.status === "done"
								? (args.status as AxScheduleStatus)
								: undefined,
						repeat:
							args.repeat === "none" ||
							args.repeat === "daily" ||
							args.repeat === "weekly"
								? (args.repeat as AxScheduleRepeat)
								: undefined,
						reminderMinutesBefore:
							typeof args.reminderMinutesBefore === "number"
								? args.reminderMinutesBefore
								: undefined,
						docPath: typeof args.docPath === "string" ? args.docPath : undefined,
						memo: typeof args.memo === "string" ? args.memo : undefined,
					},
					fs,
					now,
				);
				return { output: JSON.stringify({ ok: true, item }, null, 2) };
			}
			case "skill_ax_schedule_complete": {
				if (typeof args.id !== "string" || !args.id.trim()) {
					return { output: "Error: id is required", isError: true };
				}
				const status: AxScheduleStatus =
					args.status === "todo" ||
					args.status === "doing" ||
					args.status === "done"
						? args.status
						: "done";
				const item = await completeScheduleItem(args.id.trim(), status, fs, now);
				return { output: JSON.stringify({ ok: true, item }, null, 2) };
			}
			case "skill_ax_doc_list": {
				const scope: AxFileScope | "all" =
					args.scope === "docs" || args.scope === "vibe" ? args.scope : "all";
				const query = typeof args.query === "string" ? args.query : undefined;
				const files = await listAxFiles(scope, query, fs);
				return { output: JSON.stringify({ count: files.length, files }, null, 2) };
			}
			case "skill_ax_doc_read": {
				if (typeof args.path !== "string" || !args.path.trim()) {
					return { output: "Error: path is required", isError: true };
				}
				const content = await readAxDoc(args.path, fs);
				if (content === null) {
					return { output: `File not found: ${args.path}`, isError: true };
				}
				return { output: content };
			}
			case "skill_ax_doc_write": {
				if (
					typeof args.path !== "string" ||
					typeof args.content !== "string"
				) {
					return {
						output: "Error: path and content are required strings",
						isError: true,
					};
				}
				const result = await writeAxDoc(args.path, args.content, fs);
				return { output: JSON.stringify({ ok: true, ...result }, null, 2) };
			}
			case "skill_ax_hwp_read": {
				if (typeof args.path !== "string" || !args.path.trim()) {
					return { output: "Error: path is required", isError: true };
				}
				const file = await readAxFileBytes(args.path, fs);
				if (!file) {
					return { output: `File not found: ${args.path}`, isError: true };
				}
				const kind = detectAxHwpKind(file.bytes);
				if (kind === "unknown") {
					return {
						output: `Error: ax_hwp_unsupported: ${args.path} is not a Hangul document`,
						isError: true,
					};
				}
				const doc = extractAxHwpDocument(file.bytes);
				return {
					output: JSON.stringify(
						{ path: file.path, kind: doc.kind, paragraphs: doc.paragraphs, tables: doc.tables, markdown: doc.markdown },
						null,
						2,
					),
				};
			}
			case "skill_ax_hwpx_fill": {
				if (
					typeof args.templatePath !== "string" ||
					typeof args.markdownPath !== "string" ||
					typeof args.outputPath !== "string"
				) {
					return {
						output: "Error: templatePath, markdownPath and outputPath are required strings",
						isError: true,
					};
				}
				const result = await saveAxHwpxSubmission(
					args.templatePath,
					args.markdownPath,
					args.outputPath,
					fs,
				);
				return { output: JSON.stringify({ ok: true, ...result }, null, 2) };
			}
			default:
				return { output: `Unknown AX tool: ${toolName}`, isError: true };
		}
	} catch (err) {
		return {
			output: `Error: ${err instanceof Error ? err.message : String(err)}`,
			isError: true,
		};
	}
}

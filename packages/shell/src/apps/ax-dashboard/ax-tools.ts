import { webAdkOpfsPath } from "../../lib/web-runtime/web-adk-path";
import { type WebFs, getWebFs } from "../../lib/web-runtime/web-fs";
import {
	AX_WORK_DIR,
	type AxFileScope,
	type AxScheduleKind,
	type AxScheduleRepeat,
	type AxScheduleStatus,
	completeScheduleItem,
	deleteAxDoc,
	deleteScheduleItem,
	listAxFiles,
	listScheduleItems,
	readAxDoc,
	readAxHwpDocument,
	saveAxHwpxSubmission,
	upsertScheduleItem,
	validateAxRelativePath,
	writeAxDoc,
} from "./ax-store";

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
				return {
					output: JSON.stringify({ count: items.length, items }, null, 2),
				};
			}
			case "skill_ax_schedule_upsert": {
				if (typeof args.title !== "string" || typeof args.start !== "string") {
					return {
						output: "Error: title and start are required strings",
						isError: true,
					};
				}
				const rawRepeat =
					args.repeat !== undefined ? args.repeat : args.recurrence;
				const repeat: AxScheduleRepeat | undefined =
					rawRepeat === "none" ||
					rawRepeat === "daily" ||
					rawRepeat === "weekly" ||
					rawRepeat === "monthly"
						? rawRepeat
						: undefined;
				const weekdays = Array.isArray(args.weekdays)
					? args.weekdays.filter(
							(v): v is number =>
								typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 6,
						)
					: undefined;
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
						repeat,
						weekdays,
						reminderMinutesBefore:
							typeof args.reminderMinutesBefore === "number"
								? args.reminderMinutesBefore
								: undefined,
						docPath:
							typeof args.docPath === "string" ? args.docPath : undefined,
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
				const item = await completeScheduleItem(
					args.id.trim(),
					status,
					fs,
					now,
				);
				return { output: JSON.stringify({ ok: true, item }, null, 2) };
			}
			case "skill_ax_schedule_delete": {
				if (typeof args.id !== "string" || !args.id.trim()) {
					return { output: "Error: id is required", isError: true };
				}
				const id = args.id.trim();
				const deleted = await deleteScheduleItem(id, fs, now);
				return { output: JSON.stringify({ ok: true, id, deleted }, null, 2) };
			}
			case "skill_ax_doc_list": {
				const scope: AxFileScope | "all" =
					args.scope === "docs" || args.scope === "vibe" ? args.scope : "all";
				const query = typeof args.query === "string" ? args.query : undefined;
				const files = await listAxFiles(scope, query, fs);
				return {
					output: JSON.stringify({ count: files.length, files }, null, 2),
				};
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
				if (typeof args.path !== "string" || typeof args.content !== "string") {
					return {
						output: "Error: path and content are required strings",
						isError: true,
					};
				}
				const result = await writeAxDoc(args.path, args.content, fs);
				return { output: JSON.stringify({ ok: true, ...result }, null, 2) };
			}
			case "skill_ax_doc_delete": {
				if (typeof args.path !== "string" || !args.path.trim()) {
					return { output: "Error: path is required", isError: true };
				}
				const safePath = validateAxRelativePath(args.path, {
					allowedPrefixes: [AX_WORK_DIR],
				});
				const activeFs = fs ?? getWebFs();
				const existed = await activeFs.exists(webAdkOpfsPath(safePath));
				if (existed) {
					await deleteAxDoc(safePath, activeFs);
				}
				return {
					output: JSON.stringify(
						{ ok: true, path: safePath, deleted: existed },
						null,
						2,
					),
				};
			}
			case "skill_ax_hwp_read": {
				if (typeof args.path !== "string" || !args.path.trim()) {
					return { output: "Error: path is required", isError: true };
				}
				const doc = await readAxHwpDocument(args.path, fs);
				if (!doc) {
					return { output: `File not found: ${args.path}`, isError: true };
				}
				return { output: JSON.stringify(doc, null, 2) };
			}
			case "skill_ax_hwpx_fill": {
				if (
					typeof args.markdownPath !== "string" ||
					typeof args.outputPath !== "string"
				) {
					return {
						output:
							"Error: markdownPath and outputPath are required strings",
						isError: true,
					};
				}
				const templatePath =
					typeof args.templatePath === "string" ? args.templatePath : undefined;
				const result = await saveAxHwpxSubmission(
					templatePath,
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

import { webAdkOpfsPath } from "../../lib/web-runtime/web-adk-path";
import { type WebFs, getWebFs } from "../../lib/web-runtime/web-fs";
import { type AxHwpxReplacement, patchHwpxTemplate } from "./ax-hwp";
import {
	compileWorkspaceKb,
	searchWorkspaceKb,
} from "../../lib/web-runtime/web-kb-bridge";
import {
	saveWebMemoryFact,
	searchWebMemoryFacts,
} from "../../lib/web-runtime/web-memory-store";
import {
	type AxPptxSlideInput,
	type AxXlsxSheetInput,
	buildPptxFromSlides,
	buildXlsxFromSheets,
	parseMarkdownTablesToSheets,
	parseMarkdownToSlides,
	parsePptxToMarkdown,
	parseXlsxToMarkdown,
} from "./ax-office";
import {
	AX_ALLOWED_PREFIXES,
	AX_DOCS_DIR,
	AX_VIBE_DIR,
	type AxFileScope,
	type AxScheduleKind,
	type AxScheduleRepeat,
	type AxScheduleStatus,
	addAxDocNote,
	completeScheduleItem,
	deleteAxDoc,
	deleteScheduleItem,
	listAxFiles,
	listScheduleItems,
	notifyAxWorkspaceChanged,
	readAxDoc,
	readAxHwpDocument,
	renameAxDoc,
	saveAxHwpxSubmission,
	upsertScheduleItem,
	validateAxRelativePath,
	withAxWriteLock,
	writeAxDoc,
} from "./ax-store";
import {
	type StaticPageDeployFile,
	type StaticPageDeployInput,
	type StaticPageItem,
	type StaticPagesApiOptions,
	encodeBytesToBase64,
	suggestPageSlug,
} from "../workspace/staticPagesUtils";

export {
	AX_DASHBOARD_TOOLS,
	AX_TOOL_NAMES,
	AX_TOOL_SPECS,
	type AxToolDescriptor,
	type AxToolName,
} from "./ax-tool-specs";

const AX_OFFICE_ALLOWED_PREFIXES = AX_ALLOWED_PREFIXES;

function officeScopeForPath(safePath: string): "docs" | "vibe" | "work" {
	if (safePath === AX_DOCS_DIR || safePath.startsWith(`${AX_DOCS_DIR}/`)) {
		return "docs";
	}
	if (safePath === AX_VIBE_DIR || safePath.startsWith(`${AX_VIBE_DIR}/`)) {
		return "vibe";
	}
	return "work";
}

const HWPX_PATCH_EXAMPLE =
	'{"templatePath":"work/docs/원본.hwpx","outputPath":"work/docs/수정본.hwpx","replacements":[{"find":"기존문구","replace":"변경문구"}]}';
const HWPX_MD_EXAMPLE =
	'{"markdownPath":"work/문서.md","outputPath":"work/문서.hwpx"}';

function pickNonEmptyString(...values: unknown[]): string | undefined {
	for (const value of values) {
		if (typeof value === "string" && value.trim().length > 0) {
			return value.trim();
		}
	}
	return undefined;
}

function coerceReplacementText(value: unknown): string | undefined {
	if (typeof value === "string") return value;
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	return undefined;
}

function parseHwpxReplacementsArg(raw: unknown): AxHwpxReplacement[] | null {
	let parsed: unknown = raw;
	if (typeof parsed === "string") {
		try {
			parsed = JSON.parse(parsed);
		} catch {
			return null;
		}
	}
	if (Array.isArray(parsed)) {
		if (parsed.length === 0) return null;
		const items: AxHwpxReplacement[] = [];
		for (const entry of parsed) {
			if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
				return null;
			}
			const rec = entry as Record<string, unknown>;
			const find = [
				rec.find,
				rec.old,
				rec.from,
				rec.search,
				rec.target,
				rec.before,
			].find((v): v is string => typeof v === "string" && v.length > 0);
			let replace: string | undefined;
			for (const candidate of [
				rec.replace,
				rec.new,
				rec.to,
				rec.replacement,
				rec.after,
			]) {
				const coerced = coerceReplacementText(candidate);
				if (coerced !== undefined) {
					replace = coerced;
					break;
				}
			}
			if (find === undefined || replace === undefined) {
				return null;
			}
			items.push({ find, replace });
		}
		return items;
	}
	if (parsed && typeof parsed === "object") {
		const items: AxHwpxReplacement[] = [];
		for (const [key, value] of Object.entries(
			parsed as Record<string, unknown>,
		)) {
			if (key.length === 0) continue;
			const replace = coerceReplacementText(value);
			if (replace === undefined) return null;
			items.push({ find: key, replace });
		}
		return items.length > 0 ? items : null;
	}
	return null;
}

function parseSheetsArg(raw: unknown): AxXlsxSheetInput[] | null {
	if (!Array.isArray(raw)) return null;
	const sheets: AxXlsxSheetInput[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") return null;
		const rec = item as Record<string, unknown>;
		if (typeof rec.name !== "string" || !Array.isArray(rec.rows)) return null;
		const rows: (string | number | null)[][] = [];
		for (const row of rec.rows) {
			if (!Array.isArray(row)) return null;
			rows.push(
				row.map((cell) => {
					if (cell === null || cell === undefined) return null;
					if (typeof cell === "number" || typeof cell === "string") return cell;
					return String(cell);
				}),
			);
		}
		sheets.push({ name: rec.name, rows });
	}
	return sheets;
}

function parseSlidesArg(raw: unknown): AxPptxSlideInput[] | null {
	if (!Array.isArray(raw)) return null;
	const slides: AxPptxSlideInput[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") return null;
		const rec = item as Record<string, unknown>;
		if (typeof rec.title !== "string") return null;
		const bullets = Array.isArray(rec.bullets)
			? rec.bullets.map((b) => String(b))
			: [];
		const notes = typeof rec.notes === "string" ? rec.notes : undefined;
		const subtitle =
			typeof rec.subtitle === "string" ? rec.subtitle : undefined;
		const layout = typeof rec.layout === "string" ? rec.layout : undefined;
		const theme = typeof rec.theme === "string" ? rec.theme : undefined;
		const backgroundColor =
			typeof rec.backgroundColor === "string" ? rec.backgroundColor : undefined;
		const titleColor =
			typeof rec.titleColor === "string" ? rec.titleColor : undefined;
		const textColor =
			typeof rec.textColor === "string" ? rec.textColor : undefined;
		const accentColor =
			typeof rec.accentColor === "string" ? rec.accentColor : undefined;
		const cardColor =
			typeof rec.cardColor === "string" ? rec.cardColor : undefined;
		slides.push({
			title: rec.title,
			bullets,
			notes,
			subtitle,
			layout,
			theme,
			backgroundColor,
			titleColor,
			textColor,
			accentColor,
			cardColor,
		});
	}
	return slides;
}

export interface AxPagePublishDeps {
	fs?: WebFs;
	clock?: () => Date;
	deployStaticPageImpl?: (
		input: StaticPageDeployInput,
		options?: StaticPagesApiOptions,
	) => Promise<StaticPageItem>;
}

const AX_PAGE_PUBLISH_MAX_FILE_BYTES = 512 * 1024;
const AX_PAGE_PUBLISH_MAX_TOTAL_BYTES = 5 * 1024 * 1024;
const AX_PAGE_PUBLISH_MAX_FILES = 200;

/**
 * Workspace roots a static page may be published from. `vibe/` and `docs/`
 * are normalized to `work/vibe/` / `work/docs/` by `validateAxRelativePath`,
 * so listing all four keeps the intent explicit while `ax/` stays excluded.
 */
export const AX_PAGE_PUBLISH_ALLOWED_PREFIXES = [
	"work",
	"vibe",
	"docs",
	"projects",
] as const;

function isValidPageSlug(raw: string): boolean {
	return /^[a-z0-9-]{1,48}$/.test(raw);
}

async function collectAxPublishDirFiles(
	webFs: WebFs,
	hostDirPath: string,
	relPrefix: string,
	out: Array<{ path: string; bytes: Uint8Array }>,
): Promise<void> {
	let childNames: string[] | null = null;
	if (typeof webFs.listEntries === "function") {
		try {
			childNames = await webFs.listEntries.call(webFs, hostDirPath);
		} catch {
			childNames = [];
		}
	} else if (typeof webFs.listItems === "function") {
		const items = await webFs.listItems.call(webFs, hostDirPath);
		childNames = items
			.filter((item) => item.kind === "file")
			.map((item) => item.name);
		const subDirs = items
			.filter((item) => item.kind === "directory")
			.map((item) => item.name)
			.sort();
		for (const dirName of subDirs) {
			if (!dirName || dirName.startsWith(".")) continue;
			await collectAxPublishDirFiles(
				webFs,
				`${hostDirPath}/${dirName}`,
				relPrefix ? `${relPrefix}/${dirName}` : dirName,
				out,
			);
		}
	}
	if (childNames === null) return;
	const sorted = [...childNames].sort();
	for (const name of sorted) {
		if (!name || name.startsWith(".")) continue;
		const childHostPath = `${hostDirPath}/${name}`;
		const childRelPath = relPrefix ? `${relPrefix}/${name}` : name;
		const readBytes = webFs.readBytes;
		const bytes =
			typeof readBytes === "function"
				? await readBytes.call(webFs, childHostPath)
				: null;
		if (bytes !== null) {
			out.push({ path: childRelPath, bytes });
			continue;
		}
		try {
			if (await webFs.exists(childHostPath)) {
				await collectAxPublishDirFiles(
					webFs,
					childHostPath,
					childRelPath,
					out,
				);
			}
		} catch {
			// Unreadable entries are skipped; an empty result fails below.
		}
	}
}

async function collectAxPublishSourceFiles(
	webFs: WebFs,
	safeRelPath: string,
): Promise<Array<{ path: string; bytes: Uint8Array }>> {
	const hostPath = webAdkOpfsPath(safeRelPath);
	const readBytes = webFs.readBytes;
	if (typeof readBytes !== "function") {
		throw new Error("ax_publish_unavailable: binary OPFS readBytes is unavailable");
	}
	const direct = await readBytes.call(webFs, hostPath);
	if (direct !== null) {
		const leaf = safeRelPath.split("/").filter(Boolean).pop() ?? "index.html";
		const deployPath = /\.html?$/i.test(leaf) ? "index.html" : leaf;
		return [{ path: deployPath, bytes: direct }];
	}
	let isDir = false;
	try {
		isDir = await webFs.exists(hostPath);
	} catch {
		isDir = false;
	}
	if (!isDir) {
		throw new Error(`ax_publish_not_found: ${safeRelPath}`);
	}
	const out: Array<{ path: string; bytes: Uint8Array }> = [];
	await collectAxPublishDirFiles(webFs, hostPath, "", out);
	return out;
}

export interface AxPagePublishPreview {
	safeSource: string;
	pageSlug: string;
	title?: string;
	visibility: "private" | "public";
	files: StaticPageDeployFile[];
	totalBytes: number;
}

/**
 * Validate `skill_ax_page_publish` args and collect deploy files without
 * deploying. Used by `executeAxTool` and by the public-visibility approval
 * gate in `vivari-workspace-rpc.ts` to describe the pending publish.
 */
export async function previewAxPagePublish(
	args: Record<string, unknown>,
	fs?: WebFs,
): Promise<AxPagePublishPreview> {
	const rawSource =
		typeof args.source_path === "string"
			? args.source_path
			: typeof args.sourcePath === "string"
				? args.sourcePath
				: undefined;
	if (!rawSource || !rawSource.trim()) {
		throw new Error("source_path is required");
	}
	const safeSource = validateAxRelativePath(rawSource, {
		allowedPrefixes: [...AX_PAGE_PUBLISH_ALLOWED_PREFIXES],
	});
	if (
		args.visibility !== undefined &&
		args.visibility !== "private" &&
		args.visibility !== "public"
	) {
		throw new Error('visibility must be "private" or "public"');
	}
	const visibility = args.visibility === "public" ? "public" : "private";
	const rawSlug =
		typeof args.page_slug === "string"
			? args.page_slug.trim()
			: typeof args.pageSlug === "string"
				? args.pageSlug.trim()
				: "";
	if (rawSlug && !isValidPageSlug(rawSlug)) {
		throw new Error(
			"page_slug must use 1-48 lowercase letters, digits, or hyphens",
		);
	}
	const pageSlug = rawSlug || suggestPageSlug(safeSource);
	const title =
		typeof args.title === "string" && args.title.trim()
			? args.title.trim()
			: undefined;
	const webFs = fs ?? getWebFs();
	const collected = await collectAxPublishSourceFiles(webFs, safeSource);
	if (collected.length === 0) {
		throw new Error(
			`ax_publish_empty: no deployable files under ${safeSource}`,
		);
	}
	if (collected.length > AX_PAGE_PUBLISH_MAX_FILES) {
		throw new Error(
			`ax_publish_too_many_files: ${collected.length} files exceed the ${AX_PAGE_PUBLISH_MAX_FILES} file limit`,
		);
	}
	let totalBytes = 0;
	const files: StaticPageDeployFile[] = [];
	for (const file of collected) {
		if (file.bytes.byteLength > AX_PAGE_PUBLISH_MAX_FILE_BYTES) {
			throw new Error(
				`ax_publish_file_too_large: ${file.path} exceeds the 512KB single-file limit`,
			);
		}
		totalBytes += file.bytes.byteLength;
		files.push({
			path: file.path,
			content_base64: encodeBytesToBase64(file.bytes),
		});
	}
	if (totalBytes > AX_PAGE_PUBLISH_MAX_TOTAL_BYTES) {
		throw new Error(
			"ax_publish_total_too_large: total size exceeds the 5MB deploy limit",
		);
	}
	return { safeSource, pageSlug, title, visibility, files, totalBytes };
}

export async function executeAxTool(
	toolName: string,
	args: Record<string, unknown>,
	deps?: AxPagePublishDeps,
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
				let repeat: AxScheduleRepeat | undefined;
				if (rawRepeat !== undefined && rawRepeat !== null) {
					if (
						rawRepeat !== "none" &&
						rawRepeat !== "daily" &&
						rawRepeat !== "weekly" &&
						rawRepeat !== "monthly"
					) {
						return {
							output: `Error: invalid repeat/recurrence "${String(rawRepeat)}" (expected none|daily|weekly|monthly)`,
							isError: true,
						};
					}
					repeat = rawRepeat;
				}
				let weekdays: number[] | null | undefined;
				if (args.weekdays !== undefined) {
					if (args.weekdays === null) {
						weekdays = null;
					} else if (Array.isArray(args.weekdays)) {
						if (args.weekdays.length === 0) {
							weekdays = null;
						} else {
							const valid = args.weekdays.every(
								(v): v is number =>
									typeof v === "number" &&
									Number.isInteger(v) &&
									v >= 0 &&
									v <= 6,
							);
							if (!valid) {
								return {
									output:
										"Error: weekdays must be an array of integers between 0 (Sun) and 6 (Sat)",
									isError: true,
								};
							}
							if (repeat !== undefined && repeat !== "weekly") {
								return {
									output:
										"Error: weekdays can only be specified for weekly recurring schedules",
									isError: true,
								};
							}
							weekdays = args.weekdays as number[];
						}
					} else {
						return {
							output:
								"Error: weekdays must be an array of integers between 0 (Sun) and 6 (Sat) or null",
							isError: true,
						};
					}
				}
				const hasExplicitTime = /T\d{2}:\d{2}/.test(args.start);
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
								: hasExplicitTime
									? 0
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
			case "skill_ax_doc_rename": {
				if (
					typeof args.fromPath !== "string" ||
					!args.fromPath.trim() ||
					typeof args.toPath !== "string" ||
					!args.toPath.trim()
				) {
					return {
						output: "Error: fromPath and toPath are required strings",
						isError: true,
					};
				}
				const overwrite = args.overwrite === true;
				const result = await renameAxDoc(
					args.fromPath,
					args.toPath,
					{ overwrite },
					fs,
				);
				return { output: JSON.stringify({ ok: true, ...result }, null, 2) };
			}
			case "skill_ax_doc_delete": {
				if (typeof args.path !== "string" || !args.path.trim()) {
					return { output: "Error: path is required", isError: true };
				}
				const safePath = validateAxRelativePath(args.path, {
					allowedPrefixes: AX_ALLOWED_PREFIXES,
				});
				const deleted = await deleteAxDoc(safePath, fs);
				return {
					output: JSON.stringify(
						{ ok: true, path: safePath, deleted },
						null,
						2,
					),
				};
			}
			case "skill_ax_doc_note_add": {
				if (typeof args.path !== "string" || !args.path.trim()) {
					return { output: "Error: path is required", isError: true };
				}
				if (typeof args.text !== "string" || !args.text.trim()) {
					return { output: "Error: text is required", isError: true };
				}
				const safePath = validateAxRelativePath(args.path, {
					allowedPrefixes: AX_ALLOWED_PREFIXES,
				});
				const author =
					typeof args.author === "string" && args.author.trim()
						? args.author.trim()
						: "ai";
				const quote =
					typeof args.quote === "string" ? args.quote : undefined;
				const note = await addAxDocNote(
					safePath,
					{ text: args.text, quote, author },
					fs,
				);
				return {
					output: JSON.stringify({ ok: true, note }, null, 2),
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
				const outputPath = pickNonEmptyString(
					args.outputPath,
					args.output,
					args.targetPath,
					args.destPath,
				);
				if (!outputPath) {
					return {
						output: `Error: outputPath is required. Example: ${HWPX_PATCH_EXAMPLE}`,
						isError: true,
					};
				}
				const templatePath = pickNonEmptyString(
					args.templatePath,
					args.sourcePath,
					args.inputPath,
					args.template,
					args.originalPath,
				);
				const rawReplacements =
					args.replacements ?? args.edits ?? args.changes ?? args.replaceMap;
				if (rawReplacements !== undefined) {
					const replacements = parseHwpxReplacementsArg(rawReplacements);
					if (!replacements) {
						return {
							output: `Error: replacements must be a non-empty array of { find, replace } (or { "old": "new" } map) with non-empty find. Example: ${HWPX_PATCH_EXAMPLE}`,
							isError: true,
						};
					}
					if (!templatePath) {
						return {
							output: `Error: templatePath (.hwpx) is required when using replacements. Example: ${HWPX_PATCH_EXAMPLE}`,
							isError: true,
						};
					}
					const safeTemplate = validateAxRelativePath(templatePath, {
						allowedPrefixes: AX_ALLOWED_PREFIXES,
					});
					if (!/\.hwpx$/i.test(safeTemplate)) {
						return {
							output: `Error: ax_hwpx_invalid_template: "${safeTemplate}" must end with .hwpx (do not pass .xlsx/.md as templatePath). Example: ${HWPX_PATCH_EXAMPLE}`,
							isError: true,
						};
					}
					const safeOutput = validateAxRelativePath(outputPath, {
						allowedPrefixes: AX_ALLOWED_PREFIXES,
					});
					if (!/\.hwpx$/i.test(safeOutput)) {
						return {
							output: `Error: ax_hwpx_invalid_output: "${outputPath}" must end with .hwpx. Example: ${HWPX_PATCH_EXAMPLE}`,
							isError: true,
						};
					}
					const webFs = fs ?? getWebFs();
					const readBytes = webFs.readBytes;
					if (typeof readBytes !== "function") {
						return {
							output: "Error: binary OPFS readBytes is unavailable",
							isError: true,
						};
					}
					const patched = await withAxWriteLock(async () => {
						const output = webAdkOpfsPath(safeOutput);
						if (safeOutput === safeTemplate || (await webFs.exists(output))) {
							throw new Error(
								`ax_hwpx_output_exists: "${safeOutput}" needs a new filename`,
							);
						}
						const templateBytes = await readBytes.call(
							webFs,
							webAdkOpfsPath(safeTemplate),
						);
						if (templateBytes === null) {
							throw new Error(`ax_doc_not_found: ${safeTemplate}`);
						}
						const result = patchHwpxTemplate(templateBytes, replacements);
						await webFs.writeBytes(output, result.bytes);
						return result;
					});
					notifyAxWorkspaceChanged({
						scope: officeScopeForPath(safeOutput),
						path: safeOutput,
						action: "write",
					});
					return {
						output: JSON.stringify(
							{
								ok: true,
								path: safeOutput,
								size: patched.bytes.byteLength,
								mode: "template_patch",
								replacements: patched.replacements,
								matchedFinds: patched.matchedFinds,
								unmatchedFinds: patched.unmatchedFinds,
							},
							null,
							2,
						),
					};
				}
				if (
					typeof args.markdownPath !== "string" ||
					!args.markdownPath.trim()
				) {
					return {
						output: `Error: either markdownPath or (templatePath + replacements) is required. Patch example: ${HWPX_PATCH_EXAMPLE} | Markdown example: ${HWPX_MD_EXAMPLE}`,
						isError: true,
					};
				}
				const result = await saveAxHwpxSubmission(
					templatePath,
					args.markdownPath,
					outputPath,
					fs,
				);
				return { output: JSON.stringify({ ok: true, ...result }, null, 2) };
			}
			case "skill_ax_xlsx_read": {
				if (typeof args.path !== "string" || !args.path.trim()) {
					return { output: "Error: path is required", isError: true };
				}
				const safePath = validateAxRelativePath(args.path, {
					allowedPrefixes: AX_OFFICE_ALLOWED_PREFIXES,
				});
				const webFs = fs ?? getWebFs();
				if (typeof webFs.readBytes !== "function") {
					return {
						output: "Error: binary OPFS readBytes is unavailable",
						isError: true,
					};
				}
				const bytes = await webFs.readBytes(webAdkOpfsPath(safePath));
				if (bytes === null) {
					return { output: `File not found: ${safePath}`, isError: true };
				}
				const parsed = parseXlsxToMarkdown(bytes);
				return {
					output: JSON.stringify({ path: safePath, ...parsed }, null, 2),
				};
			}
			case "skill_ax_xlsx_write": {
				if (typeof args.outputPath !== "string" || !args.outputPath.trim()) {
					return { output: "Error: outputPath is required", isError: true };
				}
				const safePath = validateAxRelativePath(args.outputPath, {
					allowedPrefixes: AX_OFFICE_ALLOWED_PREFIXES,
				});
				if (!/\.xlsx$/i.test(safePath)) {
					return {
						output: `Error: outputPath "${args.outputPath}" must end with .xlsx`,
						isError: true,
					};
				}
				let sheets: AxXlsxSheetInput[] | null = null;
				if (args.sheets !== undefined) {
					sheets = parseSheetsArg(args.sheets);
					if (!sheets) {
						return {
							output: "Error: sheets must be an array of { name, rows }",
							isError: true,
						};
					}
				} else if (typeof args.markdown === "string") {
					sheets = parseMarkdownTablesToSheets(args.markdown);
				} else {
					return {
						output: "Error: either markdown or sheets is required",
						isError: true,
					};
				}
				if (sheets.length === 0) {
					return {
						output: "Error: no sheets or Markdown tables found to export",
						isError: true,
					};
				}
				const bytes = buildXlsxFromSheets(sheets);
				const webFs = fs ?? getWebFs();
				await withAxWriteLock(async () => {
					await webFs.writeBytes(webAdkOpfsPath(safePath), bytes);
				});
				notifyAxWorkspaceChanged({
					scope: officeScopeForPath(safePath),
					path: safePath,
					action: "write",
				});
				return {
					output: JSON.stringify(
						{
							ok: true,
							path: safePath,
							bytes: bytes.byteLength,
							sheetCount: sheets.length,
						},
						null,
						2,
					),
				};
			}
			case "skill_ax_pptx_read": {
				if (typeof args.path !== "string" || !args.path.trim()) {
					return { output: "Error: path is required", isError: true };
				}
				const safePath = validateAxRelativePath(args.path, {
					allowedPrefixes: AX_OFFICE_ALLOWED_PREFIXES,
				});
				const webFs = fs ?? getWebFs();
				if (typeof webFs.readBytes !== "function") {
					return {
						output: "Error: binary OPFS readBytes is unavailable",
						isError: true,
					};
				}
				const bytes = await webFs.readBytes(webAdkOpfsPath(safePath));
				if (bytes === null) {
					return { output: `File not found: ${safePath}`, isError: true };
				}
				const parsed = parsePptxToMarkdown(bytes);
				return {
					output: JSON.stringify({ path: safePath, ...parsed }, null, 2),
				};
			}
			case "skill_ax_pptx_write": {
				if (typeof args.outputPath !== "string" || !args.outputPath.trim()) {
					return { output: "Error: outputPath is required", isError: true };
				}
				const safePath = validateAxRelativePath(args.outputPath, {
					allowedPrefixes: AX_OFFICE_ALLOWED_PREFIXES,
				});
				if (!/\.pptx$/i.test(safePath)) {
					return {
						output: `Error: outputPath "${args.outputPath}" must end with .pptx`,
						isError: true,
					};
				}
				let slides: AxPptxSlideInput[] | null = null;
				if (args.slides !== undefined) {
					slides = parseSlidesArg(args.slides);
					if (!slides) {
						return {
							output: "Error: slides must be an array of { title, bullets, notes? }",
							isError: true,
						};
					}
				} else if (typeof args.markdown === "string") {
					slides = parseMarkdownToSlides(args.markdown);
				} else {
					return {
						output: "Error: either markdown or slides is required",
						isError: true,
					};
				}
				if (slides.length === 0) {
					return {
						output: "Error: no slides found to export",
						isError: true,
					};
				}
				if (
					typeof args.subtitle === "string" &&
					args.subtitle.trim().length > 0 &&
					!slides[0].subtitle
				) {
					slides[0] = { ...slides[0], subtitle: args.subtitle.trim() };
				}
				const pptxOpts = {
					theme: typeof args.theme === "string" ? args.theme : undefined,
					backgroundColor:
						typeof args.backgroundColor === "string"
							? args.backgroundColor
							: undefined,
					titleColor:
						typeof args.titleColor === "string" ? args.titleColor : undefined,
					textColor:
						typeof args.textColor === "string" ? args.textColor : undefined,
					accentColor:
						typeof args.accentColor === "string" ? args.accentColor : undefined,
					cardColor:
						typeof args.cardColor === "string" ? args.cardColor : undefined,
				};
				const bytes = buildPptxFromSlides(slides, pptxOpts);
				const webFs = fs ?? getWebFs();
				await withAxWriteLock(async () => {
					await webFs.writeBytes(webAdkOpfsPath(safePath), bytes);
				});
				notifyAxWorkspaceChanged({
					scope: officeScopeForPath(safePath),
					path: safePath,
					action: "write",
				});
				return {
					output: JSON.stringify(
						{
							ok: true,
							path: safePath,
							bytes: bytes.byteLength,
							slideCount: slides.length,
						},
						null,
						2,
					),
				};
			}
			case "skill_memory_save": {
				if (typeof args.content !== "string" || !args.content.trim()) {
					return { output: "Error: content is required", isError: true };
				}
				const category =
					typeof args.category === "string" && args.category.trim()
						? args.category.trim()
						: undefined;
				const namespace =
					typeof args.namespace === "string" && args.namespace.trim()
						? args.namespace.trim()
						: undefined;
				const tags = Array.isArray(args.tags)
					? args.tags.filter((t): t is string => typeof t === "string")
					: undefined;
				const sourcePath =
					typeof args.sourcePath === "string" && args.sourcePath.trim()
						? args.sourcePath.trim()
						: undefined;
				const fact = await saveWebMemoryFact(
					{
						content: args.content,
						category,
						source: "agent",
						namespace,
						tags,
						sourcePath,
					},
					fs,
				);
				return { output: JSON.stringify({ ok: true, fact }, null, 2) };
			}
			case "skill_memory_search": {
				if (typeof args.query !== "string" || !args.query.trim()) {
					return { output: "Error: query is required", isError: true };
				}
				const limit =
					typeof args.limit === "number" && Number.isFinite(args.limit)
						? args.limit
						: 10;
				const namespace =
					typeof args.namespace === "string" && args.namespace.trim()
						? args.namespace.trim()
						: undefined;
				const tags = Array.isArray(args.tags)
					? args.tags.filter((t): t is string => typeof t === "string")
					: undefined;
				const sourcePath =
					typeof args.sourcePath === "string" && args.sourcePath.trim()
						? args.sourcePath.trim()
						: undefined;
				const hits = await searchWebMemoryFacts(args.query, limit, fs, {
					namespace,
					tags,
					sourcePath,
				});
				return {
					output: JSON.stringify({ count: hits.length, hits }, null, 2),
				};
			}
			case "skill_kb_compile": {
				const scope =
					typeof args.scope === "string" && args.scope.trim()
						? args.scope.trim()
						: undefined;
				const result = await compileWorkspaceKb({ scope }, fs);
				return { output: JSON.stringify({ ok: true, ...result }, null, 2) };
			}
			case "skill_kb_search": {
				if (typeof args.query !== "string" || !args.query.trim()) {
					return { output: "Error: query is required", isError: true };
				}
				const scope =
					typeof args.scope === "string" && args.scope.trim()
						? args.scope.trim()
						: undefined;
				const limit =
					typeof args.limit === "number" && Number.isFinite(args.limit)
						? args.limit
						: 8;
				const result = await searchWorkspaceKb(
					{ query: args.query, scope, limit },
					fs,
				);
				return { output: JSON.stringify(result, null, 2) };
			}
			case "skill_ax_page_publish": {
				let preview: AxPagePublishPreview;
				try {
					preview = await previewAxPagePublish(args, fs);
				} catch (err) {
					return {
						output: `Error: ${err instanceof Error ? err.message : String(err)}`,
						isError: true,
					};
				}
				const deploy = deps?.deployStaticPageImpl;
				if (!deploy) {
					return {
						output:
							"Error: static page deploy is unavailable in this runtime (deployStaticPageImpl was not injected)",
						isError: true,
					};
				}
				const deployed = await deploy({
					page_slug: preview.pageSlug,
					...(preview.title ? { title: preview.title } : {}),
					visibility: preview.visibility,
					files: preview.files,
				});
				return {
					output: JSON.stringify(
						{
							ok: true,
							source_path: preview.safeSource,
							page_slug: deployed.page_slug,
							title: deployed.title,
							visibility: deployed.visibility,
							public_url: deployed.public_url,
							private_url: deployed.private_url,
							file_count: deployed.file_count,
							total_bytes: deployed.total_bytes,
						},
						null,
						2,
					),
				};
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

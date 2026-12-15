export interface AxToolDescriptor {
	name: string;
	description: string;
	parameters: {
		type: "object";
		properties: Record<string, unknown>;
		required: string[];
	};
	tier: number;
}

export const AX_TOOL_NAMES = [
	"skill_ax_schedule_list",
	"skill_ax_schedule_upsert",
	"skill_ax_schedule_complete",
	"skill_ax_schedule_delete",
	"skill_ax_doc_list",
	"skill_ax_doc_read",
	"skill_ax_doc_write",
	"skill_ax_doc_rename",
	"skill_ax_doc_delete",
	"skill_ax_doc_note_add",
	"skill_ax_hwp_read",
	"skill_ax_hwpx_fill",
	"skill_ax_xlsx_read",
	"skill_ax_xlsx_write",
	"skill_ax_pptx_read",
	"skill_ax_pptx_write",
	"skill_memory_save",
	"skill_memory_search",
	"skill_kb_compile",
	"skill_kb_search",
	"skill_ax_page_publish",
] as const;

export type AxToolName = (typeof AX_TOOL_NAMES)[number];

export const AX_DASHBOARD_TOOLS: AxToolDescriptor[] = [
	{
		name: "skill_ax_schedule_list",
		description:
			"List personal AX schedules, tasks, and recurring routines stored in browser OPFS (opfs://naia-adk/ax/schedule.json). Filter by scope (today/week/all), status, kind, or linked docPath.",
		parameters: {
			type: "object",
			properties: {
				scope: {
					type: "string",
					enum: ["today", "week", "all"],
					description: "Date window filter (default: all)",
				},
				status: {
					type: "string",
					enum: ["todo", "doing", "done"],
				},
				kind: {
					type: "string",
					enum: ["schedule", "task", "routine"],
				},
				docPath: {
					type: "string",
					description: "Filter by linked document relative path",
				},
			},
			required: [],
		},
		tier: 0,
	},
	{
		name: "skill_ax_schedule_upsert",
		description:
			"Create or update a personal AX schedule, task, or recurring routine in OPFS. Supports daily/weekly/monthly repeat (and optional weekdays 0-6 for weekly), reminderMinutesBefore, and linking to a document path (e.g. work/docs/daily-report.md).",
		parameters: {
			type: "object",
			properties: {
				id: { type: "string", description: "Existing item ID to update" },
				title: { type: "string", description: "Title (max 200 chars)" },
				kind: {
					type: "string",
					enum: ["schedule", "task", "routine"],
				},
				status: {
					type: "string",
					enum: ["todo", "doing", "done"],
				},
				start: {
					type: "string",
					description: "Start date/time in YYYY-MM-DD or YYYY-MM-DDTHH:mm",
				},
				end: { type: "string", description: "Optional end date/time" },
				allDay: { type: "boolean" },
				repeat: {
					type: "string",
					enum: ["none", "daily", "weekly", "monthly"],
				},
				recurrence: {
					type: "string",
					enum: ["none", "daily", "weekly", "monthly"],
					description: "Alias for repeat",
				},
				weekdays: {
					type: "array",
					items: { type: "integer", minimum: 0, maximum: 6 },
					description: "Optional weekday numbers (0=Sun..6=Sat) when repeat is weekly",
				},
				reminderMinutesBefore: {
					type: "number",
					description: "Minutes before start to fire reminder (0 = at start)",
				},
				docPath: {
					type: "string",
					description:
						"Linked document path under work/, work/docs/, work/vibe/, projects/, or ax/",
				},
				memo: { type: "string", description: "Optional memo (max 2000 chars)" },
			},
			required: ["title", "start"],
		},
		tier: 1,
	},
	{
		name: "skill_ax_schedule_complete",
		description:
			"Update the completion status (todo/doing/done) of a personal AX schedule item by ID.",
		parameters: {
			type: "object",
			properties: {
				id: { type: "string", description: "Schedule item ID" },
				status: {
					type: "string",
					enum: ["todo", "doing", "done"],
					description: "Target status (default: done)",
				},
			},
			required: ["id"],
		},
		tier: 1,
	},
	{
		name: "skill_ax_schedule_delete",
		description:
			"Delete a personal AX schedule, task, or recurring routine from OPFS by ID.",
		parameters: {
			type: "object",
			properties: {
				id: { type: "string", description: "Schedule item ID to delete" },
			},
			required: ["id"],
		},
		tier: 1,
	},
	{
		name: "skill_ax_doc_list",
		description:
			"List or search personal AX documents in work/, work/docs/, projects/, and interactive web preview files in work/vibe/.",
		parameters: {
			type: "object",
			properties: {
				scope: {
					type: "string",
					enum: ["docs", "vibe", "all"],
					description: "Folder scope (default: all)",
				},
				query: {
					type: "string",
					description: "Optional filename or content substring filter",
				},
			},
			required: [],
		},
		tier: 0,
	},
	{
		name: "skill_ax_doc_read",
		description:
			"Read a personal AX text document, web preview, or Hangul document under work/, work/docs/, work/vibe/, projects/, or ax/ (leading /workspace/ is normalized automatically). Hangul documents are returned as Markdown.",
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description:
						"Relative path under work/, work/docs/, work/vibe/, projects/, or ax/ (e.g. work/docs/welcome.md, work/file.hwpx, projects/summary.md, work/vibe/todo.html)",
				},
			},
			required: ["path"],
		},
		tier: 0,
	},
	{
		name: "skill_ax_doc_write",
		description:
			"Create or overwrite a personal AX text document or interactive HTML file under work/, work/docs/, work/vibe/, projects/, or ax/ (512KB limit; leading /workspace/ is normalized automatically). Binary originals use a separate upload and download path.",
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description:
						"Relative path under work/, work/docs/, work/vibe/, projects/, or ax/ (e.g. projects/summary.md, work/docs/report.md, work/vibe/app.html)",
				},
				content: {
					type: "string",
					description: "Full UTF-8 file content",
				},
			},
			required: ["path", "content"],
		},
		tier: 1,
	},
	{
		name: "skill_ax_doc_rename",
		description:
			"Binary-safe rename or move a file (.hwpx, .xlsx, .pptx, .md, .html, etc.) under work/, work/docs/, work/vibe/, projects/, or ax/ by copying raw bytes in OPFS and deleting the source. Rejects path traversal and destination collisions unless overwrite=true.",
		parameters: {
			type: "object",
			properties: {
				fromPath: {
					type: "string",
					description:
						"Existing source relative path under work/, work/docs/, work/vibe/, projects/, or ax/ (e.g. work/draft.hwpx)",
				},
				toPath: {
					type: "string",
					description:
						"Target relative path under work/, work/docs/, work/vibe/, projects/, or ax/ (e.g. work/final.hwpx)",
				},
				overwrite: {
					type: "boolean",
					description:
						"Whether to overwrite an existing target file (default: false)",
				},
			},
			required: ["fromPath", "toPath"],
		},
		tier: 1,
	},
	{
		name: "skill_ax_doc_delete",
		description:
			"Delete a personal AX document or web preview file under work/, work/docs/, work/vibe/, projects/, or ax/.",
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description:
						"Relative path under work/, work/docs/, work/vibe/, projects/, or ax/",
				},
			},
			required: ["path"],
		},
		tier: 1,
	},
	{
		name: "skill_ax_doc_note_add",
		description:
			"Append a reply comment or memo note onto a personal AX document in ax/doc-notes.json and notify the open AX Dashboard for live refresh.",
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description:
						"Relative path under work/, work/docs/, work/vibe/, projects/, or ax/",
				},
				text: {
					type: "string",
					description: "Note or reply comment text to append",
				},
				author: {
					type: "string",
					description: 'Author label for the note (default: "ai")',
				},
				quote: {
					type: "string",
					description: "Optional quoted excerpt from the document",
				},
			},
			required: ["path", "text"],
		},
		tier: 1,
	},
	{
		name: "skill_ax_hwp_read",
		description:
			"Read the body paragraphs and attachment table of a personal AX Hangul document (.hwp or .hwp5 original, .hwpx) in OPFS under work/, work/docs/, work/vibe/, projects/, or ax/ as Markdown (leading /workspace/ is normalized automatically). Bytes are parsed record by record, never decoded as text.",
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description:
						"Relative path under work/, work/docs/, work/vibe/, projects/, or ax/ (e.g. work/original.hwp, work/docs/original.hwpx, projects/form.hwpx)",
				},
			},
			required: ["path"],
		},
		tier: 0,
	},
	{
		name: "skill_ax_hwpx_fill",
		description:
			"기존 `.hwpx` 양식/초안의 서식·글꼴·블릿·표를 그대로 유지하며 일부 내용·예산만 고칠 때는 반드시 `templatePath` + `replacements` 모드를 사용하라. When `templatePath` + `replacements` are provided, clones the original .hwpx ZIP package verbatim (preserving header.xml, fonts, bullets, paragraph/char styles, and table borders 100%) and patches only matching paragraphs/table cells in Contents/section*.xml without requiring `markdownPath`. Alternatively, pass `markdownPath` (with optional `templatePath`) to fill or generate a submission .hwpx from approved OPFS Markdown.",
		parameters: {
			type: "object",
			properties: {
				templatePath: {
					type: "string",
					description:
						"Relative path of the .hwpx template (required when using replacements) or .hwp original under work/, work/docs/, work/vibe/, projects/, or ax/",
				},
				markdownPath: {
					type: "string",
					description:
						"Relative path of the approved Markdown under work/, work/docs/, work/vibe/, projects/, or ax/ (optional when templatePath + replacements are provided)",
				},
				replacements: {
					type: "array",
					description:
						"Optional array of { find: string, replace: string } pairs to patch matching paragraphs/table cells inside templatePath while preserving 100% of original .hwpx formatting",
					items: {
						type: "object",
						properties: {
							find: {
								type: "string",
								description:
									"Exact non-empty substring to find in a paragraph or table cell",
							},
							replace: {
								type: "string",
								description: "Replacement text",
							},
						},
						required: ["find", "replace"],
					},
				},
				outputPath: {
					type: "string",
					description:
						"Relative path for the new .hwpx file under work/, work/docs/, work/vibe/, projects/, or ax/ (must end with .hwpx)",
				},
			},
			required: ["outputPath"],
		},
		tier: 1,
	},
	{
		name: "skill_ax_xlsx_read",
		description:
			"Read an Excel (.xlsx) workbook from OPFS (work/, work/docs/, work/vibe/, projects/, ax/) and return structured sheets plus GitHub-style Markdown tables for internal AX review.",
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description:
						"Relative path under work/, work/docs/, work/vibe/, projects/, or ax/ (e.g. work/docs/budget.xlsx, projects/budget.xlsx)",
				},
			},
			required: ["path"],
		},
		tier: 0,
	},
	{
		name: "skill_ax_xlsx_write",
		description:
			"Build a standards-compliant .xlsx workbook from approved Markdown tables or explicit sheets JSON and write it to OPFS (outputPath must end with .xlsx).",
		parameters: {
			type: "object",
			properties: {
				outputPath: {
					type: "string",
					description:
						"Relative path for the output .xlsx file under work/, work/docs/, work/vibe/, projects/, or ax/ (must end with .xlsx)",
				},
				markdown: {
					type: "string",
					description:
						"Approved Markdown document containing ## <sheetName> headings and Markdown tables",
				},
				sheets: {
					type: "array",
					description:
						"Optional explicit array of { name: string, rows: (string | number | null)[][] } sheets",
				},
			},
			required: ["outputPath"],
		},
		tier: 1,
	},
	{
		name: "skill_ax_pptx_read",
		description:
			"Read a PowerPoint (.pptx) presentation from OPFS (work/, work/docs/, work/vibe/, projects/, ax/) and return structured slides plus speaker notes as Markdown for internal AX review.",
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description:
						"Relative path under work/, work/docs/, work/vibe/, projects/, or ax/ (e.g. work/docs/briefing.pptx, projects/briefing.pptx)",
				},
			},
			required: ["path"],
		},
		tier: 0,
	},
	{
		name: "skill_ax_pptx_write",
		description:
			"Build a modern styled, standards-compliant .pptx presentation from approved Markdown (## headings and bullets) or explicit slides JSON and write it to OPFS (outputPath must end with .pptx). Supports theme presets and HEX colors.",
		parameters: {
			type: "object",
			properties: {
				outputPath: {
					type: "string",
					description:
						"Relative path for the output .pptx file under work/, work/docs/, work/vibe/, projects/, or ax/ (must end with .pptx)",
				},
				markdown: {
					type: "string",
					description:
						"Approved Markdown document with ## headings as slide titles and - items as bullets",
				},
				slides: {
					type: "array",
					description:
						"Optional explicit array of { title: string, bullets: string[], notes?: string, subtitle?: string, layout?: 'cover'|'content'|'cards', theme?: string, backgroundColor?: string, accentColor?: string, titleColor?: string, textColor?: string, cardColor?: string } slides",
				},
				theme: {
					type: "string",
					description:
						"Optional visual theme preset: 'navy' (default), 'forest', 'warm', 'slate', or 'minimal'",
				},
				backgroundColor: {
					type: "string",
					description:
						"Optional slide background HEX color (e.g. '#F4F7FB' or '#1B365D')",
				},
				accentColor: {
					type: "string",
					description:
						"Optional accent bar and bullet HEX color (e.g. '#2B6CB0')",
				},
				titleColor: {
					type: "string",
					description:
						"Optional slide title text HEX color (e.g. '#1B365D')",
				},
				textColor: {
					type: "string",
					description:
						"Optional body bullet text HEX color (e.g. '#243447')",
				},
				cardColor: {
					type: "string",
					description:
						"Optional content card container HEX color (e.g. '#FFFFFF')",
				},
				subtitle: {
					type: "string",
					description:
						"Optional subtitle displayed on the cover slide (slide 1)",
				},
			},
			required: ["outputPath"],
		},
		tier: 1,
	},
	{
		name: "skill_memory_save",
		description:
			"Save a durable user preference, fact, or project note into Naia web OPFS memory (naia-adk/naia-settings/memory-facts.json) so future conversations remember it.",
		parameters: {
			type: "object",
			properties: {
				content: {
					type: "string",
					description: "Fact or preference to remember (UTF-8 text)",
				},
				category: {
					type: "string",
					description: "Optional category label (default: general)",
				},
				namespace: {
					type: "string",
					description:
						'Optional memory namespace: "personal" (default) or "org:<id>"',
				},
				tags: {
					type: "array",
					items: { type: "string" },
					description: "Optional list of tags for categorization",
				},
				sourcePath: {
					type: "string",
					description:
						"Optional source document path (sensitive paths like data-private/, .ssh/, keys/ are blocked)",
				},
			},
			required: ["content"],
		},
		tier: 1,
	},
	{
		name: "skill_memory_search",
		description:
			"Search saved Naia web OPFS memory facts by keyword query.",
		parameters: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description: "Search keywords",
				},
				limit: {
					type: "number",
					description: "Maximum number of matching facts to return (default: 10)",
				},
				namespace: {
					type: "string",
					description:
						'Optional namespace filter: "personal" or "org:<id>"',
				},
				tags: {
					type: "array",
					items: { type: "string" },
					description: "Optional tag filter",
				},
				sourcePath: {
					type: "string",
					description: "Optional sourcePath filter",
				},
			},
			required: ["query"],
		},
		tier: 0,
	},
	{
		name: "skill_kb_compile",
		description:
			"Scan OPFS knowledge/ and work/ documents (.md, .txt, .csv, .json) and compile a BM25 knowledge base persisted to naia-adk/naia-settings/knowledge/<scope>/kb.json.",
		parameters: {
			type: "object",
			properties: {
				scope: {
					type: "string",
					description: "Optional KB scope name (default: workspace)",
				},
			},
			required: [],
		},
		tier: 1,
	},
	{
		name: "skill_kb_search",
		description:
			"Search the compiled OPFS BM25 knowledge base for relevant cards and source URIs. Auto-compiles if the scope KB does not exist yet.",
		parameters: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description: "Search query text",
				},
				scope: {
					type: "string",
					description: "Optional KB scope name (default: workspace)",
				},
				limit: {
					type: "number",
					description: "Maximum number of hits to return (default: 8)",
				},
			},
			required: ["query"],
		},
		tier: 0,
	},
	{
		name: "skill_ax_page_publish",
		description:
			"Deploy a workspace file or folder (work/, vibe/, docs/, projects/) as a static page. Returns the real public_url/private_url — never invent a page URL. visibility private (default) deploys a token-gated link immediately; visibility public publishes a world-readable page and always requires explicit user approval.",
		parameters: {
			type: "object",
			properties: {
				source_path: {
					type: "string",
					description:
						"Workspace-relative file or folder to deploy (e.g. vibe/mokpo-map or work/vibe/index.html; a leading /workspace/ prefix is normalized). Only work/, vibe/, docs/, projects/ are allowed; path traversal (..) is rejected.",
				},
				page_slug: {
					type: "string",
					description:
						"Optional page address slug (lowercase letters, digits, hyphens). Auto-generated from source_path when omitted.",
				},
				title: {
					type: "string",
					description: "Optional page title",
				},
				visibility: {
					type: "string",
					enum: ["private", "public"],
					description:
						"private (default): token-gated link. public: world-readable page, always requires explicit user approval.",
				},
			},
			required: ["source_path"],
		},
		tier: 1,
	},
];

export const AX_TOOL_SPECS = AX_DASHBOARD_TOOLS;

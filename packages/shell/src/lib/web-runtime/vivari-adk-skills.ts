import { AX_TOOL_NAMES } from "../../apps/ax-dashboard/ax-tool-specs";
import { APPSTORE_TOOL_NAMES } from "./web-appstore-tools";
import {
	VIVARI_DEVELOPER_INSTRUCTIONS,
	buildVivariAppAndBgmInstructions,
} from "./vivari-codex-engine";
import { type WebFs, getWebFs } from "./web-fs";

const MAX_SKILL_BYTES = 256 * 1024;
const MAX_AGENTS_EXCERPT_CHARS = 4000;
const ADK_ROOT = "naia-adk";
const SKILLS_DIR = `${ADK_ROOT}/.agents/skills`;
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const RULE_FILE_RE = /^[a-z0-9][a-z0-9._-]{0,127}\.md$/i;
const SKILL_PATH_RE = /^\.agents\/skills\/([a-z0-9][a-z0-9_-]{0,63})\/SKILL\.md$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: Reject control characters at the skill path boundary.
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export interface AdkSkillSummary {
	name: string;
	description: string;
	path: string;
}

export interface AdkSkillDocument {
	name: string;
	path: string;
	content: string;
}

function stripQuotes(raw: string): string {
	const trimmed = raw.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

function parseSkillFrontmatter(
	content: string,
	fallbackName: string,
): { name: string; description: string } {
	const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
	if (!match) {
		return { name: fallbackName, description: "" };
	}
	let name = fallbackName;
	let description = "";
	for (const line of match[1].split(/\r?\n/)) {
		const nameMatch = /^name\s*:\s*(.+)$/.exec(line);
		if (nameMatch) {
			const parsed = stripQuotes(nameMatch[1]);
			if (parsed) name = parsed;
			continue;
		}
		const descMatch = /^description\s*:\s*(.+)$/.exec(line);
		if (descMatch) {
			description = stripQuotes(descMatch[1]);
		}
	}
	return { name, description };
}

function resolveAdkTarget(target: string): { name: string; relPath: string } {
	if (typeof target !== "string") {
		throw new Error("vivari_mount_denied");
	}
	const trimmed = target.trim();
	if (
		!trimmed ||
		trimmed.startsWith("/") ||
		trimmed.includes("\\") ||
		trimmed.includes("..") ||
		CONTROL_CHAR_RE.test(trimmed)
	) {
		throw new Error("vivari_mount_denied");
	}
	if (trimmed === "AGENTS.md") {
		return { name: "AGENTS.md", relPath: "AGENTS.md" };
	}
	if (trimmed === ".agents/context/skills-index.yaml") {
		return {
			name: "skills-index.yaml",
			relPath: ".agents/context/skills-index.yaml",
		};
	}
	if (trimmed.startsWith("rules/")) {
		const file = trimmed.slice("rules/".length);
		if (file.includes("/") || !RULE_FILE_RE.test(file)) {
			throw new Error("vivari_mount_denied");
		}
		return { name: file, relPath: `rules/${file}` };
	}
	if (trimmed.startsWith(".agents/skills/")) {
		const m = SKILL_PATH_RE.exec(trimmed);
		if (!m) {
			throw new Error("vivari_mount_denied");
		}
		return { name: m[1], relPath: `.agents/skills/${m[1]}/SKILL.md` };
	}
	if (SKILL_NAME_RE.test(trimmed)) {
		return { name: trimmed, relPath: `.agents/skills/${trimmed}/SKILL.md` };
	}
	throw new Error("vivari_mount_denied");
}

async function readCappedText(
	webFs: WebFs,
	fullPath: string,
): Promise<string | null> {
	if (typeof webFs.readBytes === "function") {
		const bytes = await webFs.readBytes(fullPath);
		if (bytes === null) return null;
		const sliced =
			bytes.byteLength > MAX_SKILL_BYTES
				? bytes.subarray(0, MAX_SKILL_BYTES)
				: bytes;
		return new TextDecoder().decode(sliced);
	}
	const text = await webFs.readText(fullPath);
	if (text === null) return null;
	const encoded = new TextEncoder().encode(text);
	if (encoded.byteLength <= MAX_SKILL_BYTES) return text;
	return new TextDecoder().decode(encoded.subarray(0, MAX_SKILL_BYTES));
}

export async function listAdkSkills(fs?: WebFs): Promise<AdkSkillSummary[]> {
	const webFs = fs ?? getWebFs();
	let entries: string[];
	try {
		entries = (await webFs.listEntries?.(SKILLS_DIR)) ?? [];
	} catch {
		return [];
	}
	const skills: AdkSkillSummary[] = [];
	for (const entry of [...entries].sort()) {
		if (!SKILL_NAME_RE.test(entry)) continue;
		const relPath = `.agents/skills/${entry}/SKILL.md`;
		let content: string | null = null;
		try {
			content = await readCappedText(webFs, `${ADK_ROOT}/${relPath}`);
		} catch {
			content = null;
		}
		if (content === null) continue;
		const meta = parseSkillFrontmatter(content, entry);
		skills.push({
			name: meta.name,
			description: meta.description,
			path: relPath,
		});
	}
	return skills;
}

export async function readAdkSkill(
	target: string,
	fs?: WebFs,
): Promise<AdkSkillDocument | null> {
	const { name, relPath } = resolveAdkTarget(target);
	const webFs = fs ?? getWebFs();
	const content = await readCappedText(webFs, `${ADK_ROOT}/${relPath}`);
	if (content === null) return null;
	return { name, path: relPath, content };
}

export async function buildVivariCodexDeveloperInstructions(
	fs?: WebFs,
): Promise<string> {
	const webFs = fs ?? getWebFs();
	const sections: string[] = [
		VIVARI_DEVELOPER_INSTRUCTIONS,
		[
			"Host Workspace RPC Protocol (call via exec tool with text(await workspace({...})) using strict double-quoted JSON):",
			'- Files: {"operation":"list","path":"/workspace"} (or /workspace/work, /workspace/docs, /workspace/vibe, /workspace/ax, /workspace/conversations, /workspace/projects, /workspace/naia-settings) | {"operation":"read","path":"/workspace/<path>","encoding":"utf8"} (including /workspace/AGENTS.md) | {"operation":"write","path":"/workspace/docs/<file>","text":"..."} (safe writes under /workspace/docs, /workspace/vibe, /workspace/work, /workspace/ax, /workspace/projects).',
			'- System & Storage: {"operation":"system_info"} returns browser platform, userAgent, CPU cores, deviceMemory, WebGPU availability, OPFS storage usage/quota/persisted status, and conversationsDir.',
			'- Web Search: {"operation":"web_search","query":"...","limit":5} searches the web via the gateway and returns structured {results, source}.',
			'- Skills: {"operation":"skill_list"} | {"operation":"skill_read","name":"<skill-name>"} (also accepts path "AGENTS.md", "rules/<file>.md", ".agents/context/skills-index.yaml", or ".agents/skills/<name>/SKILL.md").',
			`- AX Dashboard tools: {"operation":"ax_tool","tool":"<name>","args":{...}} where tool is one of: ${AX_TOOL_NAMES.join(", ")}.`,
			`- Naia App Store tools: {"operation":"appstore_tool","tool":"<name>","args":{...}} where tool is one of: ${APPSTORE_TOOL_NAMES.join(", ")}. When the user asks about the Naia App Store ("앱스토어는 뭐야?", "설치된 앱 뭐 있어?", "어떤 앱이 있어?"), ALWAYS call skill_appstore_list to query the live catalog and installed status.`,
			buildVivariAppAndBgmInstructions(),
			'- Memory: {"operation":"memory_list"} | {"operation":"memory_search","query":"...","limit":10} | {"operation":"memory_save","content":"...","category":"general"} | {"operation":"memory_delete","id":"..."}.',
			'- Knowledge Base: {"operation":"kb_sources"} | {"operation":"kb_search","query":"...","scope":"workspace","limit":8} | {"operation":"kb_compile","scope":"workspace"}.',
			"",
			"AX Dashboard & Memo vs Personal Memory Guide:",
			'- Memo / Note ("메모해줘", "메모 적어줘", "노트 저장"): ALWAYS use {"operation":"ax_tool","tool":"skill_ax_doc_write","args":{...}} to save a markdown document under work/... (Explorer workspace), and tell the user they can view/edit it in "탐색기" along with the exact file path.',
			'- Long HTML/MD files under work/...: prefer {"operation":"ax_tool","tool":"skill_ax_doc_write","args":{"path":"work/...","content":"..."}} or bind a static literal first (const html = `...`; text(await workspace({"operation":"write","path":"/workspace/work/...","text":html}))), escaping \\${ inside <script> backtick strings.',
			'- Personal Fact / Preference ("기억해줘", "내 취향 기억해"): use {"operation":"memory_save","content":"...","category":"..."} (stored in naia-settings/memory-facts.json).',
			"- AX Dashboard tabs: 일정 (schedules), 작업 (tasks), 결정 (decisions). Workspace documents and HTML previews live under work/... in 탐색기. Conversation logs are persisted under conversations/.",
			"- Office Document Workflow (공무원 문서 파이프라인: 입력·출력 = .hwp/.hwpx/.xlsx/.pptx, 내부 검토 = .md): Read input .hwp/.hwpx (skill_ax_hwp_read), .xlsx (skill_ax_xlsx_read), or .pptx (skill_ax_pptx_read) into internal AX Markdown (.md via skill_ax_doc_write) for user review, then export the approved Markdown to final .hwpx (skill_ax_hwpx_fill), .xlsx (skill_ax_xlsx_write), or .pptx (skill_ax_pptx_write).",
			'- HWPX Fill (`skill_ax_hwpx_fill`): 기존 `.hwpx` 양식 서식·표·글꼴 유지 수정은 반드시 {"operation":"ax_tool","tool":"skill_ax_hwpx_fill","args":{"templatePath":"work/docs/<원본>.hwpx","outputPath":"work/docs/<새파일>.hwpx","replacements":[{"find":"<기존문구>","replace":"<변경문구>"}]}} 호출 (`.xlsx`/`.md`를 `templatePath`에 넣지 말 것). Markdown에서 새 `.hwpx` 생성 시에는 `skill_ax_doc_write`로 먼저 `.md`를 저장한 뒤 {"markdownPath":"work/<파일>.md","outputPath":"work/<파일>.hwpx"} 호출.',
		].join("\n"),
	];

	try {
		const agentsDoc = await readAdkSkill("AGENTS.md", webFs);
		if (agentsDoc && agentsDoc.content.trim().length > 0) {
			const excerpt = agentsDoc.content.trim().slice(0, MAX_AGENTS_EXCERPT_CHARS);
			sections.push(`Workspace AGENTS.md excerpt:\n${excerpt}`);
		}
	} catch {
		// Safe on empty or mocked OPFS.
	}

	try {
		const skills = await listAdkSkills(webFs);
		if (skills.length > 0) {
			const catalog = skills
				.map((s) => (s.description ? `- ${s.name}: ${s.description}` : `- ${s.name}`))
				.join("\n");
			sections.push(`Available ADK Skills:\n${catalog}`);
		}
	} catch {
		// Safe on empty or mocked OPFS.
	}

	return sections.join("\n\n");
}

import type {
	ToolCall,
	ToolExecutionResult,
	ToolSpec,
} from "@naia-agent/domain/chat.js";
import type { ToolExecutorPort } from "@naia-agent/ports/uc1.js";
import { WEB_ADK_OPFS_DIR } from "../src/lib/web-runtime/web-adk-path";

export const OPFS_WORK_WRITE_TOOL_NAMES = ["write_file", "edit_file"] as const;
export type OpfsWorkWriteToolName = (typeof OPFS_WORK_WRITE_TOOL_NAMES)[number];
export const OPFS_WORK_MAX_FILE_BYTES = 1_048_576; // 1 MiB

export interface OpfsWritableFileStreamLike {
	write(data: string | Uint8Array): Promise<void>;
	close(): Promise<void>;
	abort?(reason?: unknown): Promise<void>;
}

export interface OpfsWritableFileHandleLike {
	getFile(): Promise<{ readonly size: number; text(): Promise<string> }>;
	createWritable(): Promise<OpfsWritableFileStreamLike>;
}

export interface OpfsWritableDirectoryHandleLike {
	getDirectoryHandle(
		name: string,
		options?: { create?: boolean },
	): Promise<OpfsWritableDirectoryHandleLike>;
	getFileHandle(
		name: string,
		options?: { create?: boolean },
	): Promise<OpfsWritableFileHandleLike>;
}

export type ValidateOpfsWorkPathResult =
	| { ok: true; normalizedPath: string; segments: readonly string[] }
	| { ok: false; error: string };

const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * Strictly validates that a target path is a relative path inside `work/`.
 * Blocks:
 * - empty / non-string paths
 * - NUL or control characters
 * - absolute paths (`/`, `\`, `~`, `C:\...`, `opfs://...`, `file://...`)
 * - path traversal (`..` or `.` segments)
 * - any path outside `work/` (including `work` itself without a filename)
 */
export function validateOpfsWorkPath(
	rawPath: unknown,
): ValidateOpfsWorkPathResult {
	if (typeof rawPath !== "string") {
		return { ok: false, error: "Error: path must be a non-empty string" };
	}
	const trimmed = rawPath.trim();
	if (!trimmed) {
		return { ok: false, error: "Error: path must be a non-empty string" };
	}
	if (CONTROL_CHAR_RE.test(trimmed)) {
		return { ok: false, error: "Error: path contains invalid control characters" };
	}
	if (
		trimmed.startsWith("/") ||
		trimmed.startsWith("\\") ||
		trimmed.startsWith("~") ||
		WINDOWS_DRIVE_RE.test(trimmed) ||
		URI_SCHEME_RE.test(trimmed)
	) {
		return {
			ok: false,
			error: "Error: absolute paths are not allowed; use a relative path under work/",
		};
	}

	const normalizedSlash = trimmed.replace(/\\/g, "/");
	const withoutDotSlash = normalizedSlash.startsWith("./")
		? normalizedSlash.slice(2)
		: normalizedSlash;

	if (withoutDotSlash.endsWith("/")) {
		return {
			ok: false,
			error: "Error: path must point to a file inside work/, not a directory",
		};
	}

	const rawSegments = withoutDotSlash.split("/");
	const segments: string[] = [];
	for (const seg of rawSegments) {
		if (!seg || seg === "." || seg === "..") {
			return {
				ok: false,
				error: "Error: path traversal or empty path segments are not allowed",
			};
		}
		segments.push(seg);
	}

	if (segments[0] !== "work" || segments.length < 2) {
		return {
			ok: false,
			error: "Error: writes are restricted to files inside work/ (e.g. work/index.html)",
		};
	}

	return {
		ok: true,
		normalizedPath: segments.join("/"),
		segments,
	};
}

function utf8ByteLength(text: string): number {
	return new TextEncoder().encode(text).byteLength;
}

function getErrorName(err: unknown): string | undefined {
	if (typeof err === "object" && err !== null && "name" in err) {
		const name = (err as { name: unknown }).name;
		if (typeof name === "string") return name;
	}
	return undefined;
}

export const OPFS_WORK_WRITE_TOOL_SPECS: readonly ToolSpec[] = [
	{
		name: "write_file",
		description:
			"OPFS 워크스페이스의 work/ 디렉터리 내부에 텍스트 파일을 생성하거나 덮어씁니다 (최대 1MB). work/ 외부 경로 및 경로 순회(..)는 차단됩니다.",
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description:
						"work/ 하위의 상대 파일 경로 (예: work/report.md, work/index.html).",
				},
				content: {
					type: "string",
					description: "저장할 UTF-8 텍스트 내용 (최대 1MB).",
				},
			},
			required: ["path", "content"],
		},
	},
	{
		name: "edit_file",
		description:
			"OPFS 워크스페이스의 work/ 디렉터리 내부 기존 텍스트 파일에서 지정된 문자열을 찾아 새 문자열로 교체합니다 (최대 1MB).",
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description: "수정할 work/ 하위 상대 파일 경로 (예: work/index.html).",
				},
				old_text: {
					type: "string",
					description: "교체할 기존 텍스트 (파일 내에 정확히 일치해야 함).",
				},
				new_text: {
					type: "string",
					description: "대체할 새 텍스트.",
				},
				replace_all: {
					type: "boolean",
					description: "true이면 일치하는 모든 구간을 교체합니다 (기본 false).",
				},
			},
			required: ["path", "old_text", "new_text"],
		},
	},
];

export interface OpfsWorkWriteToolsDeps {
	getRoot: () => Promise<OpfsWritableDirectoryHandleLike>;
	maxBytes?: number;
}

async function resolveTargetFileHandle(
	getRoot: () => Promise<OpfsWritableDirectoryHandleLike>,
	segments: readonly string[],
	create: boolean,
): Promise<OpfsWritableFileHandleLike> {
	const root = await getRoot();
	let dir = await root.getDirectoryHandle(WEB_ADK_OPFS_DIR, { create });
	for (let i = 0; i < segments.length - 1; i++) {
		dir = await dir.getDirectoryHandle(segments[i], { create });
	}
	return dir.getFileHandle(segments[segments.length - 1], { create });
}

async function writeAndCloseSafely(
	writable: OpfsWritableFileStreamLike,
	content: string,
): Promise<void> {
	try {
		await writable.write(content);
		await writable.close();
	} catch (err) {
		await writable.abort?.().catch(() => {});
		throw err;
	}
}

export function makeOpfsWorkWriteTools(
	deps: OpfsWorkWriteToolsDeps,
): ToolExecutorPort {
	const maxBytes = deps.maxBytes ?? OPFS_WORK_MAX_FILE_BYTES;

	async function executeWriteFile(
		args: Record<string, unknown>,
	): Promise<ToolExecutionResult> {
		const validated = validateOpfsWorkPath(args.path);
		if (!validated.ok) {
			return { output: validated.error, isError: true };
		}
		if (typeof args.content !== "string") {
			return { output: "Error: content must be a string", isError: true };
		}
		const bytes = utf8ByteLength(args.content);
		if (bytes > maxBytes) {
			return {
				output: `Error: file size (${bytes} bytes) exceeds the ${maxBytes}-byte limit`,
				isError: true,
			};
		}
		try {
			const fileHandle = await resolveTargetFileHandle(
				deps.getRoot,
				validated.segments,
				true,
			);
			const writable = await fileHandle.createWritable();
			await writeAndCloseSafely(writable, args.content);
			return {
				output: JSON.stringify({
					ok: true,
					path: validated.normalizedPath,
					bytes,
				}),
			};
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err);
			return { output: `Error: failed to write ${validated.normalizedPath}: ${msg}`, isError: true };
		}
	}

	async function executeEditFile(
		args: Record<string, unknown>,
	): Promise<ToolExecutionResult> {
		const validated = validateOpfsWorkPath(args.path);
		if (!validated.ok) {
			return { output: validated.error, isError: true };
		}
		const oldText =
			typeof args.old_text === "string"
				? args.old_text
				: typeof args.oldText === "string"
					? args.oldText
					: typeof args.old_string === "string"
						? args.old_string
						: null;
		const newText =
			typeof args.new_text === "string"
				? args.new_text
				: typeof args.newText === "string"
					? args.newText
					: typeof args.new_string === "string"
						? args.new_string
						: null;
		if (oldText === null || oldText.length === 0) {
			return {
				output: "Error: old_text must be a non-empty string",
				isError: true,
			};
		}
		if (newText === null) {
			return { output: "Error: new_text must be a string", isError: true };
		}
		const replaceAll = args.replace_all === true || args.replaceAll === true;

		try {
			const fileHandle = await resolveTargetFileHandle(
				deps.getRoot,
				validated.segments,
				false,
			);
			const file = await fileHandle.getFile();
			if (file.size > maxBytes) {
				return {
					output: `Error: existing file size (${file.size} bytes) exceeds the ${maxBytes}-byte limit`,
					isError: true,
				};
			}
			const existing = await file.text();
			const parts = existing.split(oldText);
			const occurrences = parts.length - 1;
			if (occurrences === 0) {
				return {
					output: `Error: old_text not found in ${validated.normalizedPath}`,
					isError: true,
				};
			}
			if (occurrences > 1 && !replaceAll) {
				return {
					output: `Error: old_text matched ${occurrences} times in ${validated.normalizedPath}; provide more context or set replace_all: true`,
					isError: true,
				};
			}

			const updated = replaceAll
				? parts.join(newText)
				: `${parts[0]}${newText}${parts.slice(1).join(oldText)}`;
			const bytes = utf8ByteLength(updated);
			if (bytes > maxBytes) {
				return {
					output: `Error: edited file size (${bytes} bytes) exceeds the ${maxBytes}-byte limit`,
					isError: true,
				};
			}

			const writable = await fileHandle.createWritable();
			await writeAndCloseSafely(writable, updated);
			return {
				output: JSON.stringify({
					ok: true,
					path: validated.normalizedPath,
					replacements: replaceAll ? occurrences : 1,
					bytes,
				}),
			};
		} catch (err: unknown) {
			const name = getErrorName(err);
			if (name === "NotFoundError") {
				return {
					output: `Error: file not found: ${validated.normalizedPath}`,
					isError: true,
				};
			}
			const msg = err instanceof Error ? err.message : String(err);
			return {
				output: `Error: failed to edit ${validated.normalizedPath}: ${msg}`,
				isError: true,
			};
		}
	}

	return {
		specs: () => [...OPFS_WORK_WRITE_TOOL_SPECS],
		async execute(call: ToolCall): Promise<ToolExecutionResult> {
			const args =
				call.args && typeof call.args === "object" && !Array.isArray(call.args)
					? (call.args as Record<string, unknown>)
					: {};
			if (call.name === "write_file") {
				return executeWriteFile(args);
			}
			if (call.name === "edit_file") {
				return executeEditFile(args);
			}
			return {
				output: `Error: unknown OPFS work write tool: ${call.name}`,
				isError: true,
			};
		},
	};
}

const OPFS_WORK_WRITE_TOOL_NAME_SET: ReadonlySet<string> = new Set(
	OPFS_WORK_WRITE_TOOL_NAMES,
);

export function withOpfsWorkWriteTools(
	base: ToolExecutorPort,
	deps: OpfsWorkWriteToolsDeps,
): ToolExecutorPort {
	const workTools = makeOpfsWorkWriteTools(deps);
	return {
		specs: () => [...base.specs(), ...workTools.specs()],
		execute: (call, opts) =>
			OPFS_WORK_WRITE_TOOL_NAME_SET.has(call.name)
				? workTools.execute(call, opts)
				: base.execute(call, opts),
	};
}

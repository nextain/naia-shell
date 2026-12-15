import { invoke } from "@tauri-apps/api/core";
import { type ReactNode, memo, useMemo, useState } from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { notifyAxWorkspaceChanged } from "../apps/ax-dashboard/ax-store";
import { openWebWorkspaceFile } from "../apps/workspace/WebWorkspace";
import { appRegistry } from "../lib/app-registry";
import { isWebMode } from "../lib/web-runtime/web-assets";
import { getWebFs, isLocalBridgeWebFsActive } from "../lib/web-runtime/web-fs";
import { useAppStore } from "../stores/app";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock";

const FILE_PATH_RE =
	/(?<![/\w])(\/[\w\-\.\/]+\.(?:html?|png|jpe?g|gif|webp|csv|json|log|pdf|tsx|ts|jsx|js|rs|py|md|yaml|yml|sh|toml)(?![.\w]))/;

const LOCAL_PATH_HREF_PREFIX = "naia-local-path:";
// Strip ASCII whitespace and control characters before checking dangerous schemes (e.g. "java\tscript:").
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberate sanitization of obfuscated URI schemes
const CONTROL_AND_SPACE_RE = /[\u0000-\u0020]+/g;
const DANGEROUS_SCHEME_RE = /^(?:javascript|data|vbscript):/i;
const SAFE_EXTERNAL_URL_RE = /^(?:https?:\/\/|mailto:)/i;
const WINDOWS_DRIVE_PATH_RE = /^[a-zA-Z]:(?:[\\/]|%5[cC]|%2[fF])/;
const PROTOCOL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

async function copyLocalPathToClipboard(path: string): Promise<boolean> {
	try {
		if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(path);
			return true;
		}
	} catch {
		// Clipboard API may be unavailable or denied; never throw from click handler.
	}
	return false;
}

function decodeLocalPathHref(href: string): string {
	const encoded = href.slice(LOCAL_PATH_HREF_PREFIX.length);
	try {
		return decodeURIComponent(encoded);
	} catch {
		return encoded;
	}
}

/**
 * Custom URL transform for ChatMarkdown that preserves http(s), mailto, # anchors,
 * and web workspace `/work/*` paths while blocking dangerous schemes and wrapping
 * unopenable local host paths (`file://`, Windows drives, Unix paths, relative paths)
 * so they never render `<a href="">` or trigger SPA page reloads.
 */
export function chatMarkdownUrlTransform(url: string, key?: string): string {
	if (key && key !== "href") {
		return defaultUrlTransform(url);
	}
	const trimmed = url.trim();
	if (!trimmed) return "";

	const compact = trimmed.replace(CONTROL_AND_SPACE_RE, "");
	if (DANGEROUS_SCHEME_RE.test(compact)) {
		return "";
	}

	if (trimmed.startsWith("#")) {
		return trimmed;
	}

	if (SAFE_EXTERNAL_URL_RE.test(trimmed)) {
		return trimmed;
	}

	if (extractWebWorkspacePathFromHref(trimmed)) {
		return trimmed;
	}

	if (
		/^file:/i.test(trimmed) ||
		WINDOWS_DRIVE_PATH_RE.test(trimmed) ||
		trimmed.startsWith("/")
	) {
		let localDisplay = trimmed;
		if (WINDOWS_DRIVE_PATH_RE.test(trimmed)) {
			try {
				localDisplay = decodeURIComponent(trimmed);
			} catch {
				localDisplay = trimmed.replace(/%5[cC]/g, "\\").replace(/%2[fF]/g, "/");
			}
		}
		return `${LOCAL_PATH_HREF_PREFIX}${encodeURIComponent(localDisplay)}`;
	}

	// Reject any other unknown URI scheme (tel:, ftp:, custom:, etc.)
	if (PROTOCOL_SCHEME_RE.test(compact)) {
		return "";
	}

	// Remaining non-URL relative file paths (./..., ../..., filename.ext)
	return `${LOCAL_PATH_HREF_PREFIX}${encodeURIComponent(trimmed)}`;
}

function LocalPathLinkButton({
	localPath,
	children,
}: {
	localPath: string;
	children: ReactNode;
}) {
	const [copied, setCopied] = useState(false);
	return (
		<button
			type="button"
			className="chat-file-deeplink"
			data-copied={copied ? "true" : undefined}
			title={
				copied
					? `경로 복사됨: ${localPath}`
					: `열 수 없는 로컬 경로 (클릭하여 복사): ${localPath}`
			}
			onClick={(event) => {
				event.preventDefault();
				event.stopPropagation();
				void copyLocalPathToClipboard(localPath).then((ok) => {
					if (ok) setCopied(true);
				});
			}}
		>
			{children}
		</button>
	);
}

const INLINE_WORKSPACE_PREFIXES = ["work/", "projects/", "ax/"] as const;
const INLINE_FILE_EXT_RE = /\.[A-Za-z0-9]{1,10}$/;

function normalizeWorkAliasPrefix(path: string): string {
	let normalized = path;
	if (normalized.startsWith("workspace/")) {
		normalized = normalized.slice("workspace/".length);
	}
	if (normalized.startsWith("naia-adk/")) {
		normalized = normalized.slice("naia-adk/".length);
	}
	if (normalized.startsWith("vibe/") || normalized.startsWith("docs/")) {
		return `work/${normalized}`;
	}
	return normalized;
}

export function extractWebWorkspacePathFromInlineCode(
	rawText: string,
): string | null {
	if (!rawText) return null;
	// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars in workspace paths
	if (/[\x00-\x1f\x7f\\<>:"|?*;]/.test(rawText)) return null;
	const trimmed = rawText.trim();
	if (!trimmed) return null;

	const normalized = normalizeWorkAliasPrefix(
		trimmed.replace(/^(?:\.\/|\/+)/, ""),
	);
	if (
		!INLINE_WORKSPACE_PREFIXES.some((prefix) => normalized.startsWith(prefix))
	) {
		return null;
	}
	if (/(?:^|\/)(?:\.\.|%2e%2e|%2e\.|\.%2e)(?:\/|$)/i.test(normalized)) {
		return null;
	}

	const segments = normalized.split("/");
	if (segments.length < 2) return null;
	for (const seg of segments) {
		if (!seg || !seg.trim() || seg === "." || seg === ".." || seg.startsWith(".")) {
			return null;
		}
	}
	const lastSeg = segments[segments.length - 1];
	if (!INLINE_FILE_EXT_RE.test(lastSeg) || lastSeg.lastIndexOf(".") <= 0) {
		return null;
	}
	return segments.join("/");
}

function normalizeSafeWorkPath(rawPathname: string): string | null {
	let decoded = rawPathname;
	try {
		decoded = decodeURIComponent(rawPathname);
	} catch {
		return null;
	}
	if (decoded.includes("\\") || decoded.includes("\0")) return null;
	const stripped = normalizeWorkAliasPrefix(
		decoded.replace(/^(?:\.\/|\/+)/, ""),
	);
	if (!stripped.startsWith("work/")) return null;
	const segments = stripped.split("/");
	if (segments.length < 2) return null;
	for (const seg of segments) {
		if (!seg || seg === "." || seg === "..") return null;
	}
	return segments.join("/");
}

export function extractWebWorkspacePathFromHref(
	href: string | undefined,
): string | null {
	if (!href) return null;
	const trimmed = href.trim();
	if (!trimmed) return null;

	const withoutHashOrQuery = trimmed.split(/[?#]/, 1)[0] ?? "";
	if (!/^https?:\/\//i.test(trimmed)) {
		if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
		return normalizeSafeWorkPath(withoutHashOrQuery);
	}

	if (/^https?:\/\//i.test(trimmed)) {
		const rawPathPart = withoutHashOrQuery.replace(/^https?:\/\/[^/]+/i, "");
		if (
			/(?:^|\/)(?:\.\.|%2e%2e|%2e\.|\.%2e)(?:\/|$)/i.test(rawPathPart) ||
			rawPathPart.includes("\\")
		) {
			return null;
		}
		try {
			const url = new URL(trimmed);
			const host = url.hostname.toLowerCase();
			const isNaiaHost = host === "naia.land" || host.endsWith(".naia.land");
			const isSameOrigin =
				typeof window !== "undefined" &&
				window.location?.origin &&
				url.origin === window.location.origin;
			if (!isNaiaHost && !isSameOrigin) return null;
			return normalizeSafeWorkPath(url.pathname);
		} catch {
			return null;
		}
	}

	return null;
}

function openFileInWorkspace(path: string): void {
	if (isWebMode()) {
		openWebWorkspaceFile(path);
		useAppStore.getState().setActiveApp("workspace");
		return;
	}
	appRegistry.getApi("workspace")?.openFile(path);
	useAppStore.getState().setActiveApp("workspace");
}

function openWebWorkspaceWorkPath(normalizedWorkPath: string): void {
	openFileInWorkspace(isLocalBridgeWebFsActive() ? normalizedWorkPath : `naia-adk/${normalizedWorkPath}`);
}

/**
 * Bridge-mode path opener: workspace-relative paths (./foo.ts, sub/bar.md,
 * docs/note.md) resolve against the PC workspace root as-is — the OPFS
 * docs/→work/docs/ alias rewrite never applies here. Unopenable external
 * local paths (file://, D:/..., ../...) fall back to clipboard copy.
 */
export function extractBridgeWorkspaceRelPath(raw: string | undefined): string | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	let pathPart = trimmed.split(/[?#]/, 1)[0] ?? "";
	if (/^https?:\/\//i.test(trimmed)) {
		let url: URL;
		try {
			url = new URL(trimmed);
		} catch {
			return null;
		}
		const host = url.hostname.toLowerCase();
		const sameOrigin =
			typeof window !== "undefined" &&
			window.location?.origin &&
			url.origin === window.location.origin;
		if (host !== "naia.land" && !host.endsWith(".naia.land") && !sameOrigin) {
			return null;
		}
		pathPart = url.pathname;
	} else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
		return null;
	}
	let rel = pathPart.replace(/^(?:\.\/|\/+)/, "");
	try {
		rel = decodeURIComponent(rel);
	} catch {
		return null;
	}
	if (rel.startsWith("naia-adk/")) rel = rel.slice("naia-adk/".length);
	if (rel.startsWith("workspace/")) rel = rel.slice("workspace/".length);
	if (
		!rel ||
		rel.includes("\\") ||
		rel.includes("\0") ||
		// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars in paths
		/[\x00-\x1f\x7f<>:"|?*;]/.test(rel) ||
		rel.split("/").some((part) => !part || part === "." || part === "..")
	) {
		return null;
	}
	return rel;
}

async function tryOpenBridgeRelativePath(raw: string): Promise<boolean> {
	if (!isLocalBridgeWebFsActive()) return false;
	const path = extractBridgeWorkspaceRelPath(raw);
	if (!path) return false;
	try {
		if (!(await getWebFs().exists(path))) return false;
		openFileInWorkspace(path);
		return true;
	} catch {
		return false;
	}
}

const CODE_FILE_EXTENSIONS: Record<string, string> = {
	bash: "sh",
	css: "css",
	html: "html",
	javascript: "js",
	js: "js",
	json: "json",
	jsx: "jsx",
	markdown: "md",
	md: "md",
	python: "py",
	py: "py",
	rust: "rs",
	rs: "rs",
	sh: "sh",
	tsx: "tsx",
	typescript: "ts",
	ts: "ts",
	yaml: "yaml",
	yml: "yml",
};

async function openCodeInWorkspace(
	code: string,
	language: string,
): Promise<void> {
	const extension = CODE_FILE_EXTENSIONS[language.toLowerCase()] ?? "txt";
	if (isWebMode()) {
		const isHtml = extension === "html";
		const scope = isHtml ? "vibe" : "docs";
		const relPath = `work/${scope}/naia-code-${Date.now()}.${extension}`;
		// Bridge mode writes straight to the PC workspace root: no naia-adk/ prefix.
		if (isLocalBridgeWebFsActive()) {
			await getWebFs().writeBytes(relPath, code);
			notifyAxWorkspaceChanged({
				scope,
				action: "write",
				path: relPath,
			});
			openFileInWorkspace(relPath);
			return;
		}
		const opfsPath = `naia-adk/${relPath}`;
		await getWebFs().writeBytes(opfsPath, code);
		notifyAxWorkspaceChanged({
			scope,
			action: "write",
			path: relPath,
		});
		openFileInWorkspace(opfsPath);
		return;
	}
	const path = await invoke<string>("write_temp_text", {
		filename: `naia-code-${Date.now()}.${extension}`,
		content: code,
	});
	openFileInWorkspace(path);
}

function processFilePaths(text: string): ReactNode[] {
	const parts = text.split(FILE_PATH_RE);
	let matchIndex = 0;
	return parts.map((part) => {
		if (!FILE_PATH_RE.test(part)) return part;
		matchIndex += 1;
		return (
			<button
				key={`file-${part}-${matchIndex}`}
				type="button"
				className="chat-file-deeplink"
				data-usage-event="chat-markdown.open-file-in-workspace-1.click"
				onClick={() => {
					if (isWebMode()) {
						if (isLocalBridgeWebFsActive()) {
							void tryOpenBridgeRelativePath(part).then((opened) => {
								if (!opened) void copyLocalPathToClipboard(part);
							});
							return;
						}
						const workPath = extractWebWorkspacePathFromHref(part);
						if (workPath) {
							openWebWorkspaceWorkPath(workPath);
							return;
						}
					}
					openFileInWorkspace(part);
				}}
				title={`워크스페이스에서 열기: ${part}`}
			>
				{part}
			</button>
		);
	});
}

const components: Components = {
	a({ href, children, ...props }) {
		if (typeof href === "string" && href.startsWith(LOCAL_PATH_HREF_PREFIX)) {
			const localPath = decodeLocalPathHref(href);
			// Bridge mode: a chat path that resolves under the PC workspace
			// opens in the viewer; anything else stays a safe clipboard copy.
			if (
				isWebMode() &&
				isLocalBridgeWebFsActive() &&
				extractBridgeWorkspaceRelPath(localPath)
			) {
				return (
					<button
						type="button"
						className="chat-file-deeplink"
						data-usage-event="chat-markdown.open-file-in-workspace-1.click"
						title={`워크스페이스에서 열기: ${localPath}`}
						onClick={(event) => {
							event.preventDefault();
							event.stopPropagation();
							void tryOpenBridgeRelativePath(localPath).then((opened) => {
								if (!opened) void copyLocalPathToClipboard(localPath);
							});
						}}
					>
						{children}
					</button>
				);
			}
			return (
				<LocalPathLinkButton localPath={localPath}>
					{children}
				</LocalPathLinkButton>
			);
		}
		if (!href || !href.trim()) {
			return (
				<span
					className="chat-blocked-link"
					title="안전하지 않은 링크가 차단되었습니다"
				>
					{children}
				</span>
			);
		}
		const workPath = extractWebWorkspacePathFromHref(href);
		if (workPath) {
			if (isWebMode()) {
				// Bridge mode resolves the raw href against the PC workspace
				// root without the OPFS docs/→work/docs/ alias rewrite.
				if (isLocalBridgeWebFsActive()) {
					const bridgeRel =
						extractBridgeWorkspaceRelPath(href) ?? workPath;
					return (
						<a
							{...props}
							href={href}
							onClick={(event) => {
								event.preventDefault();
								void tryOpenBridgeRelativePath(bridgeRel).then((opened) => {
									if (!opened) void copyLocalPathToClipboard(href);
								});
							}}
						>
							{children}
						</a>
					);
				}
				return (
					<a
						{...props}
						href={href}
						onClick={(event) => {
							event.preventDefault();
							openWebWorkspaceWorkPath(workPath);
						}}
					>
						{children}
					</a>
				);
			}
			return (
				<LocalPathLinkButton localPath={href}>
					{children}
				</LocalPathLinkButton>
			);
		}
		if (SAFE_EXTERNAL_URL_RE.test(href)) {
			return (
				<a
					{...props}
					href={href}
					target="_blank"
					rel="noopener noreferrer"
				>
					{children}
				</a>
			);
		}
		if (href.startsWith("#")) {
			return (
				<a {...props} href={href}>
					{children}
				</a>
			);
		}
		return (
			<LocalPathLinkButton localPath={href}>
				{children}
			</LocalPathLinkButton>
		);
	},
	code: ({ className, children }) => {
		if (!className && isWebMode()) {
			const rawInline =
				typeof children === "string"
					? children
					: Array.isArray(children) &&
							children.every((c) => typeof c === "string")
						? children.join("")
						: null;
			// Bridge mode resolves the raw inline path against the PC
			// workspace root without the OPFS docs/→work/docs/ alias rewrite.
			if (isLocalBridgeWebFsActive() && rawInline) {
				const bridgeRel = extractBridgeWorkspaceRelPath(rawInline);
				const lastSeg = bridgeRel?.split("/").pop() ?? "";
				const looksLikeFile =
					!!bridgeRel &&
					/\.[\dA-Za-z]{1,10}$/.test(lastSeg) &&
					lastSeg.lastIndexOf(".") > 0;
				if (bridgeRel && looksLikeFile) {
					return (
						<button
							type="button"
							className="chat-file-deeplink"
							data-usage-event="chat-markdown.open-file-in-workspace-1.click"
							style={{
								background: "none",
								border: "none",
								padding: 0,
								margin: 0,
								font: "inherit",
								color: "inherit",
								cursor: "pointer",
								display: "inline",
								textAlign: "left",
							}}
							onClick={() => {
								void tryOpenBridgeRelativePath(bridgeRel).then((opened) => {
									if (!opened) void copyLocalPathToClipboard(rawInline);
								});
							}}
							title="파일 탐색기에서 열기"
						>
							<code style={{ cursor: "pointer" }}>{children}</code>
						</button>
					);
				}
			}
			const inlinePath =
				!isLocalBridgeWebFsActive() && rawInline
					? extractWebWorkspacePathFromInlineCode(rawInline)
					: null;
			if (inlinePath) {
				return (
					<button
						type="button"
						className="chat-file-deeplink"
						data-usage-event="chat-markdown.open-file-in-workspace-1.click"
						style={{
							background: "none",
							border: "none",
							padding: 0,
							margin: 0,
							font: "inherit",
							color: "inherit",
							cursor: "pointer",
							display: "inline",
							textAlign: "left",
						}}
						onClick={() => openWebWorkspaceWorkPath(inlinePath)}
						title="파일 탐색기에서 열기"
					>
						<code style={{ cursor: "pointer" }}>{children}</code>
					</button>
				);
			}
		}
		return (
			<MarkdownCodeBlock
				className={className}
				onOpenWorkspace={handleOpenCodeInWorkspace}
			>
				{children}
			</MarkdownCodeBlock>
		);
	},
	p({ children, ...props }) {
		const processed = Array.isArray(children)
			? children.flatMap((child) =>
					typeof child === "string" ? processFilePaths(child) : [child],
				)
			: typeof children === "string"
				? processFilePaths(children)
				: children;
		return <p {...props}>{processed}</p>;
	},
};

function handleOpenCodeInWorkspace(code: string, language: string): void {
	void openCodeInWorkspace(code, language);
}

const REMARK_PLUGINS = [remarkGfm];

const OPEN_FENCE_RE = /^([ \t]{0,3})(`{3,}|~{3,})([ \t]*)([^\s`~]*)(.*)$/;

/**
 * While streaming, rewrite an unclosed trailing ```mermaid fence to
 * ```mermaid-pending so Mermaid rendering waits until the closing fence arrives.
 */
export function deferUnclosedMermaidFence(markdown: string): string {
	if (!markdown.includes("mermaid")) return markdown;
	const lines = markdown.split("\n");
	let openFenceChar = "";
	let openFenceLen = 0;
	let openLineIdx = -1;
	let openLang = "";

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		if (!openFenceChar) {
			const match = OPEN_FENCE_RE.exec(line);
			if (match) {
				const fence = match[2] ?? "";
				openFenceChar = fence[0] ?? "";
				openFenceLen = fence.length;
				openLineIdx = i;
				openLang = (match[4] ?? "").toLowerCase();
			}
		} else {
			const trimmed = line.trim();
			if (
				trimmed.length >= openFenceLen &&
				trimmed[0] === openFenceChar &&
				/^[`~]+$/.test(trimmed) &&
				trimmed.split("").every((c) => c === openFenceChar)
			) {
				openFenceChar = "";
				openFenceLen = 0;
				openLineIdx = -1;
				openLang = "";
			}
		}
	}

	if (openFenceChar && openLang === "mermaid" && openLineIdx >= 0) {
		const targetLine = lines[openLineIdx] ?? "";
		const match = OPEN_FENCE_RE.exec(targetLine);
		if (match) {
			lines[openLineIdx] = `${match[1]}${match[2]}${match[3]}mermaid-pending${match[5]}`;
			return lines.join("\n");
		}
	}
	return markdown;
}
const GESTURE_TAG_TEST_RE = /\[\[\s*gesture\s*:[^\]]*\]\]/i;
const GESTURE_TAG_GLOBAL_RE = /\[\[\s*gesture\s*:[^\]]*\]\]/gi;

export function stripChatGestureTags(text: string): string {
	if (!text || !GESTURE_TAG_TEST_RE.test(text)) return text;
	return text
		.split("\n")
		.map((line) => {
			if (!GESTURE_TAG_TEST_RE.test(line)) return line;
			const leadingIndent = line.match(/^[ \t]*/)?.[0] ?? "";
			const rest = line.slice(leadingIndent.length);
			const cleaned = rest
				.replace(GESTURE_TAG_GLOBAL_RE, "")
				.replace(/[ \t]{2,}/g, " ")
				.replace(/^[ \t]+|[ \t]+$/g, "");
			return cleaned ? `${leadingIndent}${cleaned}` : "";
		})
		.join("\n")
		.replace(/^\n+/, "");
}

export const ChatMarkdown = memo(function ChatMarkdown({
	children,
	isStreaming = false,
}: {
	children: string;
	isStreaming?: boolean;
}) {
	const normalized = useMemo(() => {
		const stripped = stripChatGestureTags(children).replace(
			/([)\]}])\*\*(?=[가-힣A-Za-z0-9])/g,
			"$1**\u200B",
		);
		return isStreaming ? deferUnclosedMermaidFence(stripped) : stripped;
	}, [children, isStreaming]);
	return (
		<Markdown
			remarkPlugins={REMARK_PLUGINS}
			skipHtml
			urlTransform={chatMarkdownUrlTransform}
			components={components}
		>
			{normalized}
		</Markdown>
	);
});

import { invoke } from "@tauri-apps/api/core";
import type { ReactNode } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { notifyAxWorkspaceChanged } from "../apps/ax-dashboard/ax-store";
import { requestAxVibeOpen } from "../apps/ax-dashboard/ax-vibe-open";
import { openWebWorkspaceFile } from "../apps/workspace/WebWorkspace";
import { appRegistry } from "../lib/app-registry";
import { isWebMode } from "../lib/web-runtime/web-assets";
import { getWebFs } from "../lib/web-runtime/web-fs";
import { useAppStore } from "../stores/app";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock";

const FILE_PATH_RE =
	/(?<![/\w])(\/[\w\-\.\/]+\.(?:html?|png|jpe?g|gif|webp|csv|json|log|pdf|tsx|ts|jsx|js|rs|py|md|yaml|yml|sh|toml)(?![.\w]))/;

const HTML_FILE_RE = /\.html?$/i;

function normalizeSafeWorkPath(rawPathname: string): string | null {
	let decoded = rawPathname;
	try {
		decoded = decodeURIComponent(rawPathname);
	} catch {
		return null;
	}
	if (decoded.includes("\\") || decoded.includes("\0")) return null;
	const stripped = decoded.replace(/^\/+/, "");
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
	if (
		withoutHashOrQuery.startsWith("/work/") ||
		withoutHashOrQuery.startsWith("work/")
	) {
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
	if (HTML_FILE_RE.test(normalizedWorkPath)) {
		requestAxVibeOpen(normalizedWorkPath);
		useAppStore.getState().setActiveApp("ax-dashboard");
		return;
	}
	openFileInWorkspace(`naia-adk/${normalizedWorkPath}`);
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
		if (isWebMode()) {
			const workPath = extractWebWorkspacePathFromHref(href);
			if (workPath) {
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
		}
		const isExternal = typeof href === "string" && /^https?:\/\//i.test(href);
		return (
			<a
				{...props}
				href={href}
				{...(isExternal
					? { target: "_blank", rel: "noopener noreferrer" }
					: {})}
			>
				{children}
			</a>
		);
	},
	code: ({ className, children }) => (
		<MarkdownCodeBlock
			className={className}
			onOpenWorkspace={(code, language) =>
				void openCodeInWorkspace(code, language)
			}
		>
			{children}
		</MarkdownCodeBlock>
	),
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

export function ChatMarkdown({ children }: { children: string }) {
	const normalized = children.replace(
		/([)\]}])\*\*(?=[가-힣A-Za-z0-9])/g,
		"$1**\u200B",
	);
	return (
		<Markdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
			{normalized}
		</Markdown>
	);
}

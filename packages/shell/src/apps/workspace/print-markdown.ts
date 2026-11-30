function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

const MARKDOWN_PRINT_STYLES = `
@page {
	margin: 14mm 16mm;
}
html,
body {
	margin: 0;
	padding: 0;
	background: #ffffff !important;
	background-image: none !important;
	color: #111827 !important;
	font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
	font-size: 14px;
	line-height: 1.65;
	-webkit-print-color-adjust: exact;
	print-color-adjust: exact;
}
.naia-print-doc {
	max-width: 100%;
	margin: 0 auto;
	background: #ffffff !important;
	color: #111827 !important;
}
.naia-print-doc h1,
.naia-print-doc h2,
.naia-print-doc h3,
.naia-print-doc h4,
.naia-print-doc h5,
.naia-print-doc h6 {
	color: #0f172a;
	margin-top: 1.25em;
	margin-bottom: 0.5em;
	line-height: 1.3;
	page-break-after: avoid;
}
.naia-print-doc h1 {
	font-size: 1.85em;
	border-bottom: 1px solid #e5e7eb;
	padding-bottom: 0.25em;
}
.naia-print-doc h2 {
	font-size: 1.45em;
	border-bottom: 1px solid #f1f5f9;
	padding-bottom: 0.2em;
}
.naia-print-doc p,
.naia-print-doc ul,
.naia-print-doc ol,
.naia-print-doc blockquote,
.naia-print-doc pre,
.naia-print-doc table {
	margin-top: 0;
	margin-bottom: 0.9em;
}
.naia-print-doc ul,
.naia-print-doc ol {
	padding-left: 1.6em;
}
.naia-print-doc blockquote {
	margin-left: 0;
	padding: 0.4em 0.9em;
	border-left: 3px solid #cbd5e1;
	background: #f8fafc;
	color: #334155;
}
.naia-print-doc a {
	color: #1d4ed8;
	text-decoration: underline;
}
.naia-print-doc hr {
	border: 0;
	border-top: 1px solid #d1d5db;
	margin: 1.2em 0;
}
.naia-print-doc img {
	max-width: 100%;
	height: auto;
	page-break-inside: avoid;
}
.naia-print-doc table {
	width: 100%;
	border-collapse: collapse;
	font-size: 0.92em;
}
.naia-print-doc th,
.naia-print-doc td {
	border: 1px solid #d1d5db;
	padding: 6px 10px;
	text-align: left;
	vertical-align: top;
}
.naia-print-doc th {
	background: #f3f4f6;
	font-weight: 600;
	color: #111827;
}
.naia-print-doc code {
	font-family: "JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
	font-size: 0.9em;
	background: #f3f4f6;
	color: #1f2937;
	padding: 0.12em 0.35em;
	border-radius: 4px;
}
.naia-print-doc pre {
	background: #f6f8fa;
	border: 1px solid #e5e7eb;
	border-radius: 6px;
	padding: 10px 12px;
	overflow: visible;
	white-space: pre-wrap;
	word-break: break-word;
	page-break-inside: avoid;
}
.naia-print-doc pre code {
	background: transparent;
	padding: 0;
	border-radius: 0;
}
.naia-print-doc button {
	display: none !important;
}
`;

export function buildMarkdownPrintDocument(
	articleHtml: string,
	title?: string,
): string {
	const safeTitle = escapeHtml(title?.trim() || "Document");
	return [
		"<!DOCTYPE html>",
		"<html>",
		"<head>",
		'<meta charset="utf-8" />',
		`<title>${safeTitle}</title>`,
		`<style>${MARKDOWN_PRINT_STYLES}</style>`,
		"</head>",
		"<body>",
		`<article class="naia-print-doc">${articleHtml}</article>`,
		"</body>",
		"</html>",
	].join("\n");
}

export interface PrintMarkdownOptions {
	title?: string;
	cleanupDelayMs?: number;
}

export function printMarkdownElement(
	articleEl: HTMLElement,
	options: PrintMarkdownOptions = {},
): boolean {
	if (typeof document === "undefined" || !document.body) {
		return false;
	}
	const iframe = document.createElement("iframe");
	iframe.setAttribute("aria-hidden", "true");
	iframe.setAttribute("data-naia-print-frame", "true");
	iframe.style.position = "fixed";
	iframe.style.right = "0";
	iframe.style.bottom = "0";
	iframe.style.width = "0";
	iframe.style.height = "0";
	iframe.style.border = "0";
	iframe.style.visibility = "hidden";
	iframe.style.pointerEvents = "none";

	document.body.appendChild(iframe);

	const printDoc = iframe.contentDocument;
	const printWin = iframe.contentWindow;
	if (!printDoc || !printWin || typeof printWin.print !== "function") {
		iframe.remove();
		return false;
	}

	const html = buildMarkdownPrintDocument(articleEl.innerHTML, options.title);
	printDoc.open();
	printDoc.write(html);
	printDoc.close();

	let cleaned = false;
	let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
	const cleanup = () => {
		if (cleaned) return;
		cleaned = true;
		if (fallbackTimer !== null) {
			clearTimeout(fallbackTimer);
			fallbackTimer = null;
		}
		if (iframe.parentNode) {
			iframe.remove();
		}
	};

	printWin.addEventListener?.("afterprint", cleanup, { once: true });
	fallbackTimer = setTimeout(cleanup, options.cleanupDelayMs ?? 1500);

	try {
		printWin.focus?.();
		printWin.print();
		return true;
	} catch {
		cleanup();
		return false;
	}
}

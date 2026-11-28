import { type WebFs, getWebFs } from "../../lib/web-runtime/web-fs";
import {
	AX_DOCS_DIR,
	AX_VIBE_DIR,
	guessAxFileMimeType,
	readAxFileBytes,
	validateAxRelativePath,
} from "./ax-store";

/**
 * Trigger a 1-click browser local file download for an OPFS file
 * preserving the original filename (supports `.hwpx`, `.hwp`, `.md`, `.html`, etc.).
 */
export async function downloadAxFile(
	relPath: string,
	fs: WebFs = getWebFs(),
	savedText?: string,
): Promise<{ path: string; fileName: string; size: number }> {
	const path = validateAxRelativePath(relPath, {
		allowedPrefixes: [AX_DOCS_DIR, AX_VIBE_DIR],
	});
	const fileName = path.split("/").pop() ?? "download";
	// A save followed by a download uses the text saved for that request.
	const file = savedText === undefined
		? await readAxFileBytes(path, fs)
		: {
				path,
				fileName,
				bytes: new TextEncoder().encode(savedText),
				mimeType: guessAxFileMimeType(fileName),
			};
	if (!file) {
		throw new Error(`ax_doc_not_found: ${relPath}`);
	}
	if (
		typeof document === "undefined" ||
		typeof URL === "undefined" ||
		typeof URL.createObjectURL !== "function"
	) {
		throw new Error("ax_download_unsupported: browser download API unavailable");
	}
	const copy = new Uint8Array(file.bytes.byteLength);
	copy.set(file.bytes);
	const blob = new Blob([copy.buffer], { type: file.mimeType });
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = file.fileName;
	anchor.rel = "noopener";
	anchor.style.display = "none";
	document.body.appendChild(anchor);
	try {
		anchor.click();
	} finally {
		anchor.remove();
		if (typeof URL.revokeObjectURL === "function") {
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		}
	}
	return {
		path: file.path,
		fileName: file.fileName,
		size: file.bytes.byteLength,
	};
}

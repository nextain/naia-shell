/** Load transfer functionality only when the migration flow is requested. */
export function loadTransfer() {
	return import("./archive");
}

type Transfer = Awaited<ReturnType<typeof loadTransfer>>;

import { getWebFs } from "../web-runtime/web-fs";

/** WebFs `naia-adk` root prefix for transfer-relative paths. */
const ADK_REL_ROOT = "naia-adk";

function isMissing(error: unknown): boolean {
	return (
		error instanceof DOMException &&
		(error.name === "NotFoundError" || error.name === "TypeMismatchError")
	);
}

/** Export the current workspace as a ZIP download assembled in memory. */
export async function downloadWebTransfer(transfer: Transfer, conversationsDir: string) {
	const { assertTransferPath } = await import("./policy");
	const fs = getWebFs();
	const files = new Map<string, Uint8Array>();

	async function walk(relDir: string, prefix: string): Promise<void> {
		let items: Array<{ name: string; kind: "file" | "directory" }>;
		try {
			items = (await fs.listItems?.(relDir)) ?? [];
		} catch (error) {
			if (isMissing(error)) return;
			throw error;
		}
		for (const item of items) {
			const path = prefix ? `${prefix}/${item.name}` : item.name;
			const rel = relDir ? `${relDir}/${item.name}` : item.name;
			if (prefix === "conversations" && item.kind === "directory" && item.name.startsWith("u-")) continue;
			try {
				assertTransferPath(item.kind === "directory" ? `${path}/placeholder.txt` : path);
			} catch {
				continue;
			}
			if (item.kind === "directory") {
				await walk(rel, path);
			} else {
				try {
					const bytes = await fs.readBytes?.(rel);
					if (bytes) files.set(path, bytes);
				} catch (error) {
					if (!isMissing(error)) throw error;
				}
			}
		}
	}
	for (const path of ["docs", "skills", "knowledge", "memory", ".agents/skills"]) {
		await walk(`${ADK_REL_ROOT}/${path}`, path);
	}
	// Strip the account-specific directory from exported conversation paths.
	const conversations = conversationsDir.replace(/^naia-adk\//, "");
	await walk(`${ADK_REL_ROOT}/${conversations}`, "conversations");
	for (const path of ["naia-settings/config.json", "naia-settings/ui-config.json", "naia-settings/memory/store.json"]) {
		try {
			assertTransferPath(path);
		} catch {
			continue;
		}
		try {
			const bytes = await fs.readBytes?.(`${ADK_REL_ROOT}/${path}`);
			if (bytes) files.set(path, bytes);
		} catch (error) {
			if (!isMissing(error)) throw error;
		}
	}
	const chunks: Uint8Array[] = [];
	await transfer.createArchive({
		list: async () => [...files.keys()],
		async *read(path: string) {
			const bytes = files.get(path);
			if (!bytes) throw new Error("workspace file missing");
			for (let offset = 0; offset < bytes.byteLength; offset += 64 * 1024) {
				yield bytes.slice(offset, offset + 64 * 1024);
			}
		},
	}, { write: async (chunk: Uint8Array) => { chunks.push(chunk); } },
	{ shellFormat: "0.2.5", adkFormat: "1" });
	const blob = new Blob(chunks as BlobPart[], { type: "application/zip" });
	const url = URL.createObjectURL(blob);
	let handedOff = false;
	try {
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = "naia-transfer-v1.zip";
		anchor.click();
		handedOff = true;
		setTimeout(() => {
			URL.revokeObjectURL(url);
		}, 60_000);
	} finally {
		if (!handedOff) {
			URL.revokeObjectURL(url);
		}
	}
}

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface DefaultWorkspaceOptions {
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
	homedir?: string;
	/** Returns the real OS documents folder (Windows), or null when unknown. */
	documentsDir?: () => string | null;
}

const DEFAULT_DIR_NAME = "Naia";

function queryWindowsDocumentsDir(): string | null {
	try {
		const out = execFileSync(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", "[Environment]::GetFolderPath('MyDocuments')"],
			{ encoding: "utf8", timeout: 5000, windowsHide: true },
		).trim();
		return out.length > 0 ? out : null;
	} catch {
		return null;
	}
}

/** Default workspace: <Documents>\Naia on Windows (OneDrive-aware), ~/Documents/Naia elsewhere. */
export function resolveDefaultWorkspaceRoot(opts: DefaultWorkspaceOptions = {}): string {
	const platform = opts.platform ?? process.platform;
	const env = opts.env ?? process.env;
	const home = opts.homedir ?? os.homedir();
	if (platform === "win32") {
		const docs = (opts.documentsDir ?? queryWindowsDocumentsDir)();
		if (docs) return path.win32.join(docs, DEFAULT_DIR_NAME);
		const profile = env.USERPROFILE || home;
		return path.win32.join(profile, "Documents", DEFAULT_DIR_NAME);
	}
	return path.posix.join(home, "Documents", DEFAULT_DIR_NAME);
}

export function ensureDefaultWorkspace(opts: DefaultWorkspaceOptions = {}): {
	path: string;
	created: boolean;
} {
	const root = resolveDefaultWorkspaceRoot(opts);
	const existed = fs.existsSync(root);
	fs.mkdirSync(root, { recursive: true, mode: 0o700 });
	return { path: root, created: !existed };
}

/** Explicit --workspace-allow values win as-is; otherwise create and use the default folder. */
export function resolveEffectiveWorkspaceAllow(
	explicit: string[],
	opts: DefaultWorkspaceOptions = {},
): { workspaceAllow: string[]; source: "explicit" | "default" } {
	if (explicit.length > 0) return { workspaceAllow: [...explicit], source: "explicit" };
	return { workspaceAllow: [ensureDefaultWorkspace(opts).path], source: "default" };
}

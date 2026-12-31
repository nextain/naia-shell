import { openWebWorkspaceFile } from "../../apps/workspace/WebWorkspace";
import { useAppStore } from "../../stores/app";
import { WEB_ADK_PATH, webAdkOpfsPath } from "./web-adk-path";
import { getWebFs, type WebFs } from "./web-fs";

export type WebLogRetentionPolicy = "7d" | "30d" | "unlimited";

export const WEB_AGENT_LOGS_REL_DIR = "logs";
export const WEB_AGENT_LOGS_DEFAULT_FILE = "logs/agent.log";
export const WEB_LOG_RETENTION_STORAGE_KEY = "naia-web-log-retention";

const DEFAULT_RETENTION: WebLogRetentionPolicy = "30d";
const LOG_DATE_RE = /(\d{4})-(\d{2})-(\d{2})/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface WebAgentLogsStats {
	fileCount: number;
	totalBytes: number;
	files: string[];
	latestFile: string | null;
}

export function isWebLogRetentionPolicy(
	value: unknown,
): value is WebLogRetentionPolicy {
	return value === "7d" || value === "30d" || value === "unlimited";
}

export function getWebLogRetention(): WebLogRetentionPolicy {
	try {
		const raw = localStorage.getItem(WEB_LOG_RETENTION_STORAGE_KEY);
		if (isWebLogRetentionPolicy(raw)) return raw;
	} catch {
		// localStorage unavailable
	}
	return DEFAULT_RETENTION;
}

export function setWebLogRetention(policy: WebLogRetentionPolicy): void {
	try {
		localStorage.setItem(WEB_LOG_RETENTION_STORAGE_KEY, policy);
	} catch {
		// localStorage unavailable
	}
}

export function formatLogBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseLogFileDateMs(fileName: string): number | null {
	const match = LOG_DATE_RE.exec(fileName);
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const ms = Date.UTC(year, month - 1, day);
	return Number.isFinite(ms) ? ms : null;
}

export async function getWebAgentLogsStats(
	fs: WebFs = getWebFs(),
): Promise<WebAgentLogsStats> {
	const dirPath = webAdkOpfsPath(WEB_AGENT_LOGS_REL_DIR);
	const rawEntries = fs.listEntries ? await fs.listEntries(dirPath) : [];
	const files = rawEntries
		.filter((name) => name && !name.startsWith("."))
		.sort((a, b) => b.localeCompare(a));

	let totalBytes = 0;
	for (const name of files) {
		const fullPath = `${dirPath}/${name}`;
		if (fs.readBytes) {
			const bytes = await fs.readBytes(fullPath);
			if (bytes) totalBytes += bytes.byteLength;
		} else {
			const text = await fs.readText(fullPath);
			if (text) totalBytes += new TextEncoder().encode(text).byteLength;
		}
	}

	return {
		fileCount: files.length,
		totalBytes,
		files,
		latestFile: files.length > 0 ? `${WEB_AGENT_LOGS_REL_DIR}/${files[0]}` : null,
	};
}

export async function pruneWebAgentLogs(
	policy: WebLogRetentionPolicy = getWebLogRetention(),
	nowMs: number = Date.now(),
	fs: WebFs = getWebFs(),
): Promise<WebAgentLogsStats & { removedCount: number }> {
	if (policy === "unlimited") {
		const stats = await getWebAgentLogsStats(fs);
		return { ...stats, removedCount: 0 };
	}

	const maxDays = policy === "7d" ? 7 : 30;
	const cutoffMs = nowMs - maxDays * MS_PER_DAY;
	const dirPath = webAdkOpfsPath(WEB_AGENT_LOGS_REL_DIR);
	const statsBefore = await getWebAgentLogsStats(fs);
	let removedCount = 0;

	for (const name of statsBefore.files) {
		const fileMs = parseLogFileDateMs(name);
		if (fileMs !== null && fileMs < cutoffMs) {
			if (fs.removeFile) {
				await fs.removeFile(`${dirPath}/${name}`, { userInitiated: true });
				removedCount += 1;
			}
		}
	}

	const statsAfter = await getWebAgentLogsStats(fs);
	return { ...statsAfter, removedCount };
}

export async function clearWebAgentLogs(
	fs: WebFs = getWebFs(),
): Promise<WebAgentLogsStats & { removedCount: number }> {
	const dirPath = webAdkOpfsPath(WEB_AGENT_LOGS_REL_DIR);
	const statsBefore = await getWebAgentLogsStats(fs);
	let removedCount = 0;

	for (const name of statsBefore.files) {
		if (fs.removeFile) {
			await fs.removeFile(`${dirPath}/${name}`, { userInitiated: true });
			removedCount += 1;
		}
	}

	const statsAfter = await getWebAgentLogsStats(fs);
	return { ...statsAfter, removedCount };
}

export async function openWebAgentLogsInExplorer(
	fs: WebFs = getWebFs(),
): Promise<string> {
	const dirPath = webAdkOpfsPath(WEB_AGENT_LOGS_REL_DIR);
	await fs.ensureDir(dirPath);
	const stats = await getWebAgentLogsStats(fs);
	let targetRel = stats.latestFile;

	if (!targetRel) {
		targetRel = WEB_AGENT_LOGS_DEFAULT_FILE;
		const defaultOpfsPath = webAdkOpfsPath(targetRel);
		if (!(await fs.exists(defaultOpfsPath))) {
			await fs.writeBytes(
				defaultOpfsPath,
				`# NAIA Agent Logs\n[${new Date().toISOString()}] [INFO] Agent log directory initialized.\n`,
			);
		}
	}

	const workspacePath = `${WEB_ADK_PATH}/${targetRel}`;
	openWebWorkspaceFile(workspacePath);
	useAppStore.getState().setActiveApp("workspace");
	return workspacePath;
}

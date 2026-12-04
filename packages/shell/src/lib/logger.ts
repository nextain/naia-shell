/**
 * Minimal structured logger for Phase 1.
 * Replaces forbidden console.log/warn/error.
 * Bridges to Rust stderr via `frontend_log` command for terminal visibility.
 * TODO: Replace with @naia/shared/logger in Phase 2.
 */

import { invoke } from "@tauri-apps/api/core";

type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_PRIORITY: Record<LogLevel, number> = {
	debug: 0,
	info: 1,
	warn: 2,
	error: 3,
};

const currentLevel: LogLevel = "debug";
const MAX_RECENT_LOGS = 200;
const recentLogsBuffer: string[] = [];

function recordRecentLog(formatted: string): void {
	recentLogsBuffer.push(formatted);
	if (recentLogsBuffer.length > MAX_RECENT_LOGS) {
		recentLogsBuffer.splice(0, recentLogsBuffer.length - MAX_RECENT_LOGS);
	}
}

function shouldLog(level: LogLevel): boolean {
	// Entry/branch debug logs are DEV-ONLY (logging_principle P1): Vite defines
	// import.meta.env.DEV=true for `pnpm dev`/tauri:dev and false for release
	// builds, so `Logger.debug` traces are stripped from the shipped app.
	if (
		level === "debug" &&
		!(typeof import.meta !== "undefined" && import.meta.env?.DEV)
	)
		return false;
	return LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[currentLevel];
}

function formatMessage(
	level: LogLevel,
	component: string,
	message: string,
	data?: Record<string, unknown>,
): string {
	const timestamp = new Date().toISOString();
	const base = `[${timestamp}] [${level.toUpperCase()}] [${component}] ${message}`;
	if (data) {
		return `${base} ${JSON.stringify(data)}`;
	}
	return base;
}

/** Send log to Rust stderr (fire-and-forget, never blocks) */
function bridgeToRust(level: LogLevel, formatted: string): void {
	invoke("frontend_log", { level, message: formatted }).catch(() => {});
}

// biome-ignore lint/complexity/noStaticOnlyClass: Logger is intentionally a static utility
export class Logger {
	static getRecentLogs(limit = MAX_RECENT_LOGS): string[] {
		if (limit <= 0) return [];
		return recentLogsBuffer.slice(-limit);
	}

	static clearRecentLogs(): void {
		recentLogsBuffer.length = 0;
	}

	static debug(
		component: string,
		message: string,
		data?: Record<string, unknown>,
	) {
		if (!shouldLog("debug")) return;
		const msg = formatMessage("debug", component, message, data);
		recordRecentLog(msg);
		globalThis.console.debug(msg);
		bridgeToRust("debug", msg);
	}

	static info(
		component: string,
		message: string,
		data?: Record<string, unknown>,
	) {
		if (!shouldLog("info")) return;
		const msg = formatMessage("info", component, message, data);
		recordRecentLog(msg);
		globalThis.console.info(msg);
		bridgeToRust("info", msg);
	}

	static warn(
		component: string,
		message: string,
		data?: Record<string, unknown>,
	) {
		if (!shouldLog("warn")) return;
		const msg = formatMessage("warn", component, message, data);
		recordRecentLog(msg);
		globalThis.console.warn(msg);
		bridgeToRust("warn", msg);
	}

	static error(
		component: string,
		message: string,
		data?: Record<string, unknown>,
	) {
		if (!shouldLog("error")) return;
		const msg = formatMessage("error", component, message, data);
		recordRecentLog(msg);
		globalThis.console.error(msg);
		bridgeToRust("error", msg);
	}
}

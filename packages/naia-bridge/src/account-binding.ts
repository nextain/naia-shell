import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type AccountBindingPlatform = "pc" | "mobile" | "web";

export interface AccountBindingRecord {
	version: 1;
	accountToken: string;
	accountId?: string;
	deviceName: string;
	platform: AccountBindingPlatform;
	boundAt: string;
}

export const ACCOUNT_BINDING_FILE_NAME = "account-binding.json";
export const MAX_ACCOUNT_TOKEN_BYTES = 4096;

/**
 * Validates a raw account Bearer token (strict printable ASCII, <= 4096 bytes).
 * Returns trimmed token or null if invalid.
 */
export function validateAccountToken(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	if (Buffer.byteLength(trimmed, "utf8") > MAX_ACCOUNT_TOKEN_BYTES) return null;
	// Reject whitespace, CR/LF, and ASCII control characters
	if (!/^[\x21-\x7e]+$/.test(trimmed)) return null;
	return trimmed;
}

export function sanitizeAccountDeviceName(raw: unknown, fallback?: string): string {
	if (typeof raw === "string") {
		const trimmed = raw.trim();
		if (trimmed.length > 0) {
			return trimmed.length > 128 ? trimmed.slice(0, 128) : trimmed;
		}
	}
	const host = (fallback ?? os.hostname() ?? "naia-bridge").trim();
	return host.length > 0 ? host.slice(0, 128) : "naia-bridge";
}

export function sanitizeAccountPlatform(raw: unknown): AccountBindingPlatform {
	if (raw === "pc" || raw === "mobile" || raw === "web") {
		return raw;
	}
	return "pc";
}

export function resolveAccountBindingPath(stateDir: string): string {
	return path.join(stateDir, ACCOUNT_BINDING_FILE_NAME);
}

export async function loadAccountBinding(
	stateDir: string,
): Promise<AccountBindingRecord | null> {
	const filePath = resolveAccountBindingPath(stateDir);
	try {
		const raw = await fs.readFile(filePath, "utf8");
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		if (!parsed || typeof parsed !== "object" || parsed.version !== 1) {
			return null;
		}
		const accountToken = validateAccountToken(parsed.accountToken);
		if (!accountToken) return null;
		const deviceName = sanitizeAccountDeviceName(parsed.deviceName);
		const platform = sanitizeAccountPlatform(parsed.platform);
		const accountId =
			typeof parsed.accountId === "string" &&
			parsed.accountId.trim().length > 0 &&
			parsed.accountId.length <= 128
				? parsed.accountId.trim()
				: undefined;
		const boundAt =
			typeof parsed.boundAt === "string" && parsed.boundAt.trim().length > 0
				? parsed.boundAt
				: new Date().toISOString();
		return {
			version: 1,
			accountToken,
			...(accountId ? { accountId } : {}),
			deviceName,
			platform,
			boundAt,
		};
	} catch {
		return null;
	}
}

export async function saveAccountBinding(
	stateDir: string,
	input: {
		accountToken: string;
		accountId?: string;
		deviceName?: string;
		platform?: AccountBindingPlatform;
		boundAt?: string;
	},
): Promise<AccountBindingRecord> {
	const accountToken = validateAccountToken(input.accountToken);
	if (!accountToken) {
		throw new Error("invalid_account_token");
	}
	const record: AccountBindingRecord = {
		version: 1,
		accountToken,
		...(input.accountId ? { accountId: input.accountId } : {}),
		deviceName: sanitizeAccountDeviceName(input.deviceName),
		platform: sanitizeAccountPlatform(input.platform),
		boundAt: input.boundAt ?? new Date().toISOString(),
	};
	await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
	const filePath = resolveAccountBindingPath(stateDir);
	const tmpPath = path.join(
		stateDir,
		`.account-binding-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tmp`,
	);
	await fs.writeFile(tmpPath, `${JSON.stringify(record, null, 2)}\n`, {
		encoding: "utf8",
		mode: 0o600,
	});
	await fs.chmod(tmpPath, 0o600);
	await fs.rename(tmpPath, filePath);
	return record;
}

export async function deleteAccountBinding(stateDir: string): Promise<boolean> {
	const filePath = resolveAccountBindingPath(stateDir);
	try {
		await fs.unlink(filePath);
		return true;
	} catch (err) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
			return false;
		}
		throw err;
	}
}

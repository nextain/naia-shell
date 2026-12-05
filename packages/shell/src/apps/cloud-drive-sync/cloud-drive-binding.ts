import {
	getWebAuthKey,
	getWebBaseUrl,
	isWebAuthenticated,
} from "../../lib/web-runtime/web-auth";
import { saveTokens } from "./oauth-pkce";
import type { CloudDriveProviderId } from "./types";

const REMOTE_FOLDER_STORAGE_KEY = "naia-cloud-drive-remote-folders";
const BINDING_PATH = "/api/v1/cloud-drive/binding";

export interface CloudDriveBindingBound {
	bound: true;
	provider: CloudDriveProviderId;
	remoteFolder: string;
	access_token: string;
	expires_at?: number;
}

export interface CloudDriveBindingUnbound {
	bound: false;
}

export type CloudDriveBindingResponse =
	| CloudDriveBindingBound
	| CloudDriveBindingUnbound;

export interface SaveCloudDriveBindingInput {
	provider: CloudDriveProviderId;
	remoteFolder: string;
	refresh_token?: string;
	access_token?: string;
	expires_at?: number;
}

function buildBindingUrl(): string | null {
	const base = getWebBaseUrl();
	if (!base) return null;
	return `${base.replace(/\/+$/, "")}${BINDING_PATH}`;
}

function buildAuthHeaders(extra?: Record<string, string>): HeadersInit {
	const headers: Record<string, string> = { ...(extra ?? {}) };
	const key = getWebAuthKey();
	if (key) {
		headers.Authorization = `Bearer ${key}`;
	}
	return headers;
}

function isValidProvider(value: unknown): value is CloudDriveProviderId {
	return value === "onedrive" || value === "google-drive";
}

export async function fetchCloudDriveBinding(
	fetchImpl: typeof fetch = fetch,
): Promise<CloudDriveBindingResponse | null> {
	if (!isWebAuthenticated()) return null;
	const url = buildBindingUrl();
	if (!url) return null;
	try {
		const res = await fetchImpl(url, {
			method: "GET",
			credentials: "include",
			headers: buildAuthHeaders({ Accept: "application/json" }),
		});
		if (!res.ok) return null;
		const data = (await res.json()) as Record<string, unknown>;
		if (data?.bound === false) {
			return { bound: false };
		}
		if (
			data?.bound === true &&
			isValidProvider(data.provider) &&
			typeof data.access_token === "string" &&
			data.access_token.trim().length > 0
		) {
			return {
				bound: true,
				provider: data.provider,
				remoteFolder:
					typeof data.remoteFolder === "string" &&
					data.remoteFolder.trim().length > 0
						? data.remoteFolder.trim()
						: data.provider === "onedrive"
							? "NaiaADK"
							: "Naia ADK Sync",
				access_token: data.access_token.trim(),
				expires_at:
					typeof data.expires_at === "number" ? data.expires_at : undefined,
			};
		}
		return null;
	} catch {
		return null;
	}
}

export async function saveCloudDriveBinding(
	input: SaveCloudDriveBindingInput,
	fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
	if (!isWebAuthenticated()) return false;
	const url = buildBindingUrl();
	if (!url) return false;
	try {
		const res = await fetchImpl(url, {
			method: "PUT",
			credentials: "include",
			headers: buildAuthHeaders({
				"Content-Type": "application/json",
				Accept: "application/json",
			}),
			body: JSON.stringify(input),
		});
		return res.ok;
	} catch {
		return false;
	}
}

export async function deleteCloudDriveBinding(
	fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
	if (!isWebAuthenticated()) return false;
	const url = buildBindingUrl();
	if (!url) return false;
	try {
		const res = await fetchImpl(url, {
			method: "DELETE",
			credentials: "include",
			headers: buildAuthHeaders({ Accept: "application/json" }),
		});
		return res.ok;
	} catch {
		return false;
	}
}

export function applyRemoteBindingToLocal(
	binding: CloudDriveBindingBound,
): void {
	saveTokens(binding.provider, {
		accessToken: binding.access_token,
		expiresAt: binding.expires_at ?? Date.now() + 3600_000,
		tokenType: "Bearer",
	});
	try {
		if (typeof localStorage !== "undefined") {
			const raw = localStorage.getItem(REMOTE_FOLDER_STORAGE_KEY);
			const current = raw
				? (JSON.parse(raw) as Record<string, string>)
				: {};
			current[binding.provider] = binding.remoteFolder;
			localStorage.setItem(
				REMOTE_FOLDER_STORAGE_KEY,
				JSON.stringify(current),
			);
		}
	} catch {
		// ignore storage failure
	}
}

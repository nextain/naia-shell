import type { CloudDriveProviderId } from "./types";

export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const ONEDRIVE_SCOPE = "Files.ReadWrite.AppFolder offline_access";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const ONEDRIVE_AUTH_URL =
	"https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize";
const ONEDRIVE_TOKEN_URL =
	"https://login.microsoftonline.com/consumers/oauth2/v2.0/token";

export interface OAuthTokenSet {
	accessToken: string;
	refreshToken?: string;
	expiresAt: number;
	tokenType: string;
	scope?: string;
}

const memoryTokens = new Map<CloudDriveProviderId, OAuthTokenSet>();

function sessionStorageKey(provider: CloudDriveProviderId): string {
	return `naia.cloud-drive-sync.tokens.${provider}`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/g, "");
}

export function generateCodeVerifier(length = 64): string {
	const clamped = Math.max(43, Math.min(128, Math.floor(length)));
	const randomBytes = new Uint8Array(Math.ceil((clamped * 3) / 4));
	crypto.getRandomValues(randomBytes);
	return bytesToBase64Url(randomBytes).slice(0, clamped);
}

export async function generateCodeChallenge(verifier: string): Promise<string> {
	const encoded = new TextEncoder().encode(verifier);
	const digest = await crypto.subtle.digest("SHA-256", encoded);
	return bytesToBase64Url(new Uint8Array(digest));
}

export function buildAuthorizeUrl(params: {
	provider: CloudDriveProviderId;
	clientId: string;
	redirectUri: string;
	codeChallenge: string;
	state: string;
	scope?: string;
}): string {
	const base =
		params.provider === "google-drive" ? GOOGLE_AUTH_URL : ONEDRIVE_AUTH_URL;
	const defaultScope =
		params.provider === "google-drive" ? GOOGLE_DRIVE_SCOPE : ONEDRIVE_SCOPE;

	const url = new URL(base);
	url.searchParams.set("client_id", params.clientId);
	url.searchParams.set("redirect_uri", params.redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", params.scope ?? defaultScope);
	url.searchParams.set("code_challenge", params.codeChallenge);
	url.searchParams.set("code_challenge_method", "S256");
	url.searchParams.set("state", params.state);
	if (params.provider === "google-drive") {
		url.searchParams.set("access_type", "offline");
		url.searchParams.set("prompt", "consent");
	}
	return url.toString();
}

interface RawTokenResponse {
	access_token?: string;
	refresh_token?: string;
	expires_in?: number;
	token_type?: string;
	scope?: string;
	error?: string;
	error_description?: string;
}

async function postTokenEndpoint(
	provider: CloudDriveProviderId,
	body: URLSearchParams,
	fetchImpl: typeof fetch,
): Promise<RawTokenResponse> {
	const endpoint =
		provider === "google-drive" ? GOOGLE_TOKEN_URL : ONEDRIVE_TOKEN_URL;
	const res = await fetchImpl(endpoint, {
		method: "POST",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body: body.toString(),
	});

	let json: RawTokenResponse = {};
	try {
		json = (await res.json()) as RawTokenResponse;
	} catch {
		// ignore non-json error body
	}

	if (!res.ok || !json.access_token) {
		const errCode = json.error ?? `http_${res.status}`;
		throw new Error(
			`OAuth token request failed (${provider}, status=${res.status}, error=${errCode})`,
		);
	}
	return json;
}

export async function exchangeAuthorizationCode(params: {
	provider: CloudDriveProviderId;
	clientId: string;
	code: string;
	codeVerifier: string;
	redirectUri: string;
	fetchImpl?: typeof fetch;
	now?: () => number;
}): Promise<OAuthTokenSet> {
	const body = new URLSearchParams({
		grant_type: "authorization_code",
		client_id: params.clientId,
		code: params.code,
		code_verifier: params.codeVerifier,
		redirect_uri: params.redirectUri,
	});
	const json = await postTokenEndpoint(
		params.provider,
		body,
		params.fetchImpl ?? fetch,
	);
	const nowMs = (params.now ?? Date.now)();
	const expiresInSec =
		typeof json.expires_in === "number" && Number.isFinite(json.expires_in)
			? json.expires_in
			: 3600;
	return {
		accessToken: json.access_token as string,
		refreshToken: json.refresh_token,
		expiresAt: nowMs + expiresInSec * 1000,
		tokenType: json.token_type ?? "Bearer",
		scope: json.scope,
	};
}

export async function refreshAccessToken(params: {
	provider: CloudDriveProviderId;
	clientId: string;
	refreshToken: string;
	fetchImpl?: typeof fetch;
	now?: () => number;
}): Promise<OAuthTokenSet> {
	const body = new URLSearchParams({
		grant_type: "refresh_token",
		client_id: params.clientId,
		refresh_token: params.refreshToken,
	});
	const json = await postTokenEndpoint(
		params.provider,
		body,
		params.fetchImpl ?? fetch,
	);
	const nowMs = (params.now ?? Date.now)();
	const expiresInSec =
		typeof json.expires_in === "number" && Number.isFinite(json.expires_in)
			? json.expires_in
			: 3600;
	return {
		accessToken: json.access_token as string,
		refreshToken: json.refresh_token ?? params.refreshToken,
		expiresAt: nowMs + expiresInSec * 1000,
		tokenType: json.token_type ?? "Bearer",
		scope: json.scope,
	};
}

export function saveTokens(
	provider: CloudDriveProviderId,
	tokens: OAuthTokenSet,
	options?: { persistToSession?: boolean },
): void {
	memoryTokens.set(provider, { ...tokens });
	if (options?.persistToSession && typeof sessionStorage !== "undefined") {
		try {
			sessionStorage.setItem(
				sessionStorageKey(provider),
				JSON.stringify(tokens),
			);
		} catch {
			// ignore quota/private mode errors
		}
	}
}

export function loadTokens(
	provider: CloudDriveProviderId,
): OAuthTokenSet | null {
	const mem = memoryTokens.get(provider);
	if (mem) return { ...mem };
	if (typeof sessionStorage !== "undefined") {
		try {
			const raw = sessionStorage.getItem(sessionStorageKey(provider));
			if (raw) {
				const parsed = JSON.parse(raw) as OAuthTokenSet;
				if (parsed && typeof parsed.accessToken === "string") {
					memoryTokens.set(provider, parsed);
					return { ...parsed };
				}
			}
		} catch {
			// ignore corrupt storage
		}
	}
	return null;
}

export function clearTokens(provider: CloudDriveProviderId): void {
	memoryTokens.delete(provider);
	if (typeof sessionStorage !== "undefined") {
		try {
			sessionStorage.removeItem(sessionStorageKey(provider));
		} catch {
			// ignore
		}
	}
}

export function isTokenExpired(
	tokens: OAuthTokenSet,
	skewMs = 60_000,
	now: () => number = Date.now,
): boolean {
	return now() + skewMs >= tokens.expiresAt;
}

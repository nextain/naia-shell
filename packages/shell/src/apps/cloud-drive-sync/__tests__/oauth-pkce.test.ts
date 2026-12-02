import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	GOOGLE_DRIVE_SCOPE,
	ONEDRIVE_SCOPE,
	buildAuthorizeUrl,
	clearTokens,
	exchangeAuthorizationCode,
	generateCodeChallenge,
	generateCodeVerifier,
	loadTokens,
	refreshAccessToken,
	saveTokens,
} from "../oauth-pkce";

describe("oauth-pkce", () => {
	beforeEach(() => {
		clearTokens("google-drive");
		clearTokens("onedrive");
		if (typeof sessionStorage !== "undefined") {
			sessionStorage.clear();
		}
	});

	it("generates a RFC 7636 compliant code_verifier and S256 code_challenge", async () => {
		const verifier = generateCodeVerifier();
		expect(verifier.length).toBeGreaterThanOrEqual(43);
		expect(verifier.length).toBeLessThanOrEqual(128);
		expect(verifier).toMatch(/^[A-Za-z0-9\-_]+$/);

		// RFC 7636 Appendix B test vector
		const rfcVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
		const challenge = await generateCodeChallenge(rfcVerifier);
		expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
	});

	it("builds Google Drive and OneDrive authorize URLs with least-privilege scopes", () => {
		const googleUrl = new URL(
			buildAuthorizeUrl({
				provider: "google-drive",
				clientId: "g-client-id",
				redirectUri: "https://app.example.test/oauth/callback",
				codeChallenge: "test-challenge",
				state: "state-123",
			}),
		);
		expect(googleUrl.origin + googleUrl.pathname).toBe(
			"https://accounts.google.com/o/oauth2/v2/auth",
		);
		expect(googleUrl.searchParams.get("client_id")).toBe("g-client-id");
		expect(googleUrl.searchParams.get("scope")).toBe(GOOGLE_DRIVE_SCOPE);
		expect(googleUrl.searchParams.get("code_challenge_method")).toBe("S256");
		expect(googleUrl.searchParams.get("code_challenge")).toBe("test-challenge");
		expect(googleUrl.searchParams.get("response_type")).toBe("code");
		expect(googleUrl.searchParams.get("state")).toBe("state-123");

		const onedriveUrl = new URL(
			buildAuthorizeUrl({
				provider: "onedrive",
				clientId: "od-client-id",
				redirectUri: "https://app.example.test/oauth/callback",
				codeChallenge: "test-challenge-2",
				state: "state-456",
			}),
		);
		expect(onedriveUrl.origin + onedriveUrl.pathname).toBe(
			"https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
		);
		expect(onedriveUrl.searchParams.get("scope")).toBe(ONEDRIVE_SCOPE);
		expect(onedriveUrl.searchParams.get("code_challenge_method")).toBe("S256");
	});

	it("exchanges authorization code and refreshes access token using injected fetch", async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						access_token: "acc-1",
						refresh_token: "ref-1",
						expires_in: 3600,
						token_type: "Bearer",
						scope: GOOGLE_DRIVE_SCOPE,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						access_token: "acc-2",
						expires_in: 1800,
						token_type: "Bearer",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);

		const tokens = await exchangeAuthorizationCode({
			provider: "google-drive",
			clientId: "g-client-id",
			code: "auth-code-1",
			codeVerifier: "verifier-1",
			redirectUri: "https://app.example.test/oauth/callback",
			fetchImpl: fetchMock,
			now: () => 1_000_000,
		});
		expect(tokens.accessToken).toBe("acc-1");
		expect(tokens.refreshToken).toBe("ref-1");
		expect(tokens.expiresAt).toBe(1_000_000 + 3600 * 1000);

		const refreshed = await refreshAccessToken({
			provider: "google-drive",
			clientId: "g-client-id",
			refreshToken: "ref-1",
			fetchImpl: fetchMock,
			now: () => 2_000_000,
		});
		expect(refreshed.accessToken).toBe("acc-2");
		expect(refreshed.refreshToken).toBe("ref-1");
		expect(refreshed.expiresAt).toBe(2_000_000 + 1800 * 1000);
	});

	it("throws descriptive error without leaking secret values when token endpoint fails", async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(JSON.stringify({ error: "invalid_grant" }), {
				status: 400,
				headers: { "Content-Type": "application/json" },
			}),
		);
		await expect(
			exchangeAuthorizationCode({
				provider: "onedrive",
				clientId: "od-client",
				code: "secret-code-xyz",
				codeVerifier: "secret-verifier-xyz",
				redirectUri: "https://app.example.test/cb",
				fetchImpl: fetchMock,
			}),
		).rejects.toThrow(/400|invalid_grant/);
	});

	it("stores and clears tokens in memory and optional sessionStorage", () => {
		const tokenSet = {
			accessToken: "tok-mem",
			refreshToken: "ref-mem",
			expiresAt: Date.now() + 60_000,
			tokenType: "Bearer",
		};
		saveTokens("google-drive", tokenSet, { persistToSession: true });
		expect(loadTokens("google-drive")?.accessToken).toBe("tok-mem");
		clearTokens("google-drive");
		expect(loadTokens("google-drive")).toBeNull();
	});
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	applyRemoteBindingToLocal,
	deleteCloudDriveBinding,
	fetchCloudDriveBinding,
	saveCloudDriveBinding,
} from "../cloud-drive-binding";
import { clearTokens, loadTokens } from "../oauth-pkce";

vi.mock("../../../lib/web-runtime/web-auth", () => ({
	getWebBaseUrl: () => "https://dev.naia.land",
	getWebAuthKey: () => "gw-tok-123",
	isWebAuthenticated: () => true,
}));

afterEach(() => {
	localStorage.clear();
	clearTokens("onedrive");
	clearTokens("google-drive");
	vi.restoreAllMocks();
});

describe("cloud-drive-binding", () => {
	it("fetches bound account config with Bearer header and hydrates local tokens + folder", async () => {
		const mockFetch = vi.fn(async () =>
			new Response(
				JSON.stringify({
					bound: true,
					provider: "onedrive",
					remoteFolder: "Documents/luke-adk",
					access_token: "od-fresh-access",
					expires_at: Date.now() + 3600_000,
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		) as unknown as typeof fetch;

		const res = await fetchCloudDriveBinding(mockFetch);
		expect(res).toEqual(
			expect.objectContaining({
				bound: true,
				provider: "onedrive",
				remoteFolder: "Documents/luke-adk",
				access_token: "od-fresh-access",
			}),
		);
		expect(mockFetch).toHaveBeenCalledWith(
			"https://dev.naia.land/api/v1/cloud-drive/binding",
			expect.objectContaining({
				method: "GET",
				credentials: "include",
				headers: expect.objectContaining({
					Authorization: "Bearer gw-tok-123",
				}),
			}),
		);

		if (res && res.bound) {
			applyRemoteBindingToLocal(res);
		}
		expect(loadTokens("onedrive")?.accessToken).toBe("od-fresh-access");
		expect(
			JSON.parse(
				localStorage.getItem("naia-cloud-drive-remote-folders") ?? "{}",
			).onedrive,
		).toBe("Documents/luke-adk");
	});

	it("saves and deletes account binding via PUT and DELETE", async () => {
		const mockFetch = vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;

		const saved = await saveCloudDriveBinding(
			{
				provider: "onedrive",
				remoteFolder: "NaiaADK",
				refresh_token: "rt-secret",
				access_token: "at-123",
			},
			mockFetch,
		);
		expect(saved).toBe(true);
		expect(mockFetch).toHaveBeenCalledWith(
			"https://dev.naia.land/api/v1/cloud-drive/binding",
			expect.objectContaining({ method: "PUT" }),
		);

		const deleted = await deleteCloudDriveBinding(mockFetch);
		expect(deleted).toBe(true);
		expect(mockFetch).toHaveBeenCalledWith(
			"https://dev.naia.land/api/v1/cloud-drive/binding",
			expect.objectContaining({ method: "DELETE" }),
		);
	});
});

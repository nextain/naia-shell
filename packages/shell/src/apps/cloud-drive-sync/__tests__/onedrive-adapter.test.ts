import { describe, expect, it, vi } from "vitest";
import {
	ONEDRIVE_SIMPLE_UPLOAD_LIMIT,
	createOneDriveAdapter,
} from "../onedrive-adapter";
import { AuthExpiredError } from "../types";

describe("onedrive-adapter", () => {
	it("lists files recursively from AppFolder", async () => {
		const fetchMock = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.includes("/special/approot:/NaiaADK:/children")) {
				return new Response(
					JSON.stringify({
						value: [
							{
								id: "dir-work",
								name: "work",
								folder: { childCount: 1 },
							},
						],
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/items/dir-work/children")) {
				return new Response(
					JSON.stringify({
						value: [
							{
								id: "file-a",
								name: "note.md",
								size: 12,
								eTag: "etag-1",
								lastModifiedDateTime: "2026-12-01T00:00:00Z",
								file: {
									hashes: { sha256Hash: "ABCDEF" },
								},
							},
						],
					}),
					{ status: 200 },
				);
			}
			return new Response("not found", { status: 404 });
		});

		const adapter = createOneDriveAdapter({
			getAccessToken: () => "od-token",
			fetchImpl: fetchMock,
			sleep: async () => {},
		});

		const files = await adapter.listFiles();
		expect(files).toHaveLength(1);
		expect(files[0]).toMatchObject({
			id: "file-a",
			path: "work/note.md",
			size: 12,
			etag: "etag-1",
			sha256: "abcdef",
		});
	});

	it("uploads small files via simple PUT and large files (>4MiB) via uploadSession chunks", async () => {
		const smallFetch = vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			expect(init?.method).toBe("PUT");
			expect(url).toContain("/special/approot:/NaiaADK/work/a.txt:/content");
			return new Response(
				JSON.stringify({
					id: "od-small-1",
					name: "a.txt",
					size: 3,
					lastModifiedDateTime: "2026-12-01T00:00:00Z",
					eTag: "etag-small",
				}),
				{ status: 200 },
			);
		});

		const smallAdapter = createOneDriveAdapter({
			getAccessToken: () => "od-token",
			fetchImpl: smallFetch,
			sleep: async () => {},
		});
		const smallRes = await smallAdapter.uploadFile(
			"work/a.txt",
			new Uint8Array([1, 2, 3]),
		);
		expect(smallRes.id).toBe("od-small-1");
		expect(smallRes.path).toBe("work/a.txt");

		// Large file (> 4 MiB)
		const bigData = new Uint8Array(ONEDRIVE_SIMPLE_UPLOAD_LIMIT + 1024);
		const chunkRanges: string[] = [];
		const largeFetch = vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			if (url.includes("createUploadSession")) {
				return new Response(
					JSON.stringify({
						uploadUrl: "https://upload.onedrive.test/session/abc",
					}),
					{ status: 200 },
				);
			}
			if (url === "https://upload.onedrive.test/session/abc") {
				const headers = new Headers(init?.headers);
				chunkRanges.push(headers.get("Content-Range") ?? "");
				if (chunkRanges.length === 1) {
					return new Response(JSON.stringify({ nextExpectedRanges: [] }), {
						status: 202,
					});
				}
				return new Response(
					JSON.stringify({
						id: "od-big-1",
						name: "big.bin",
						size: bigData.byteLength,
						lastModifiedDateTime: "2026-12-01T00:00:00Z",
					}),
					{ status: 201 },
				);
			}
			return new Response("unexpected", { status: 500 });
		});

		const largeAdapter = createOneDriveAdapter({
			getAccessToken: () => "od-token",
			fetchImpl: largeFetch,
			chunkSize: 3_276_800,
			sleep: async () => {},
		});
		const bigRes = await largeAdapter.uploadFile("work/big.bin", bigData);
		expect(bigRes.id).toBe("od-big-1");
		expect(chunkRanges.length).toBe(2);
		expect(chunkRanges[0]).toMatch(/^bytes 0-3276799\//);
	});

	it("respects Retry-After on 429 and throws AuthExpiredError on 401", async () => {
		let calls = 0;
		const delays: number[] = [];
		const fetchMock = vi.fn<typeof fetch>(async () => {
			calls++;
			if (calls === 1) {
				return new Response("throttled", {
					status: 429,
					headers: { "Retry-After": "3" },
				});
			}
			return new Response(new Uint8Array([9, 8]), { status: 200 });
		});

		const adapter = createOneDriveAdapter({
			getAccessToken: () => "od-token",
			fetchImpl: fetchMock,
			sleep: async (ms) => {
				delays.push(ms);
			},
		});
		const bytes = await adapter.downloadFile("item-1");
		expect(Array.from(bytes)).toEqual([9, 8]);
		expect(delays).toEqual([3000]);

		const authFailFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(new Response("unauthorized", { status: 401 }));
		const adapter2 = createOneDriveAdapter({
			getAccessToken: () => "expired",
			fetchImpl: authFailFetch,
			sleep: async () => {},
		});
		await expect(adapter2.downloadFile("item-1")).rejects.toBeInstanceOf(
			AuthExpiredError,
		);
	});
});

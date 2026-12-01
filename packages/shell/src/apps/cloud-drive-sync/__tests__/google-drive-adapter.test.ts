import { describe, expect, it, vi } from "vitest";
import {
	GOOGLE_DRIVE_SIMPLE_UPLOAD_LIMIT,
	createGoogleDriveAdapter,
} from "../google-drive-adapter";
import { AuthExpiredError } from "../types";

describe("google-drive-adapter", () => {
	it("creates and caches folder hierarchy under Naia ADK Sync", async () => {
		const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			if (method === "GET" && url.includes("/drive/v3/files?")) {
				return new Response(JSON.stringify({ files: [] }), { status: 200 });
			}
			if (method === "POST" && url.includes("/drive/v3/files")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as { name: string };
				return new Response(
					JSON.stringify({ id: `folder-${body.name}`, name: body.name }),
					{ status: 200 },
				);
			}
			return new Response("not found", { status: 404 });
		});

		const adapter = createGoogleDriveAdapter({
			getAccessToken: () => "gd-token",
			fetchImpl: fetchMock,
			sleep: async () => {},
		});

		const id1 = await adapter.ensureFolder("work/docs");
		const id2 = await adapter.ensureFolder("work/docs");
		expect(id1).toBe("folder-docs");
		expect(id2).toBe("folder-docs");
		// Second call should hit cache (no extra POST/GET calls)
		const postCalls = fetchMock.mock.calls.filter(
			([, init]) => (init?.method ?? "GET") === "POST",
		);
		expect(postCalls.length).toBe(3); // root + work + docs
	});

	it("uploads small files via multipart with appProperties.naiaSha256", async () => {
		const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			if (method === "GET" && url.includes("/drive/v3/files?")) {
				return new Response(
					JSON.stringify({ files: [{ id: "root-id", name: "Naia ADK Sync" }] }),
					{ status: 200 },
				);
			}
			if (method === "POST" && url.includes("uploadType=multipart")) {
				const bodyStr = String(init?.body ?? "");
				expect(bodyStr).toContain("naiaSha256");
				expect(bodyStr).toContain("deadbeef");
				return new Response(
					JSON.stringify({
						id: "file-1",
						name: "hello.txt",
						size: "5",
						modifiedTime: "2026-12-01T00:00:00Z",
						appProperties: { naiaSha256: "deadbeef" },
					}),
					{ status: 200 },
				);
			}
			return new Response("unexpected", { status: 500 });
		});

		const adapter = createGoogleDriveAdapter({
			getAccessToken: () => "gd-token",
			fetchImpl: fetchMock,
			sleep: async () => {},
		});

		const entry = await adapter.uploadFile(
			"hello.txt",
			new TextEncoder().encode("hello"),
			{ sha256: "deadbeef" },
		);
		expect(entry.id).toBe("file-1");
		expect(entry.path).toBe("hello.txt");
		expect(entry.sha256).toBe("deadbeef");
	});

	it("uploads files larger than 5 MiB via resumable upload session", async () => {
		const bigData = new Uint8Array(GOOGLE_DRIVE_SIMPLE_UPLOAD_LIMIT + 128);
		let sawResumableInit = false;
		let sawSessionPut = false;

		const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			if (method === "GET" && url.includes("/drive/v3/files?")) {
				return new Response(
					JSON.stringify({ files: [{ id: "root-id", name: "Naia ADK Sync" }] }),
					{ status: 200 },
				);
			}
			if (method === "POST" && url.includes("uploadType=resumable")) {
				sawResumableInit = true;
				return new Response(null, {
					status: 200,
					headers: { Location: "https://upload.example.test/session/1" },
				});
			}
			if (method === "PUT" && url === "https://upload.example.test/session/1") {
				sawSessionPut = true;
				return new Response(
					JSON.stringify({
						id: "big-file-1",
						name: "big.bin",
						size: String(bigData.byteLength),
						modifiedTime: "2026-12-01T00:00:00Z",
						appProperties: { naiaSha256: "bighash" },
					}),
					{ status: 200 },
				);
			}
			return new Response("unexpected", { status: 500 });
		});

		const adapter = createGoogleDriveAdapter({
			getAccessToken: () => "gd-token",
			fetchImpl: fetchMock,
			sleep: async () => {},
		});

		const entry = await adapter.uploadFile("big.bin", bigData, {
			sha256: "bighash",
		});
		expect(sawResumableInit).toBe(true);
		expect(sawSessionPut).toBe(true);
		expect(entry.id).toBe("big-file-1");
		expect(entry.size).toBe(bigData.byteLength);
	});

	it("retries on 429 with backoff and throws AuthExpiredError on 401", async () => {
		let attempts = 0;
		const delays: number[] = [];
		const fetchMock = vi.fn<typeof fetch>(async () => {
			attempts++;
			if (attempts === 1) {
				return new Response("rate limited", { status: 429 });
			}
			return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
		});

		const adapter = createGoogleDriveAdapter({
			getAccessToken: () => "gd-token",
			fetchImpl: fetchMock,
			baseDelayMs: 10,
			sleep: async (ms) => {
				delays.push(ms);
			},
		});

		const bytes = await adapter.downloadFile("file-1");
		expect(Array.from(bytes)).toEqual([1, 2, 3]);
		expect(attempts).toBe(2);
		expect(delays.length).toBe(1);

		const authFailFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(new Response("unauthorized", { status: 401 }));
		const adapter2 = createGoogleDriveAdapter({
			getAccessToken: () => "expired",
			fetchImpl: authFailFetch,
			sleep: async () => {},
		});
		await expect(adapter2.downloadFile("file-1")).rejects.toBeInstanceOf(
			AuthExpiredError,
		);
	});
});

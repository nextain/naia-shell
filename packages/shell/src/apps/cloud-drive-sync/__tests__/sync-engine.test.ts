import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../../../lib/web-runtime/opfs-cloud-backup";
import { webAdkOpfsPath } from "../../../lib/web-runtime/web-adk-path";
import type { WebFs, WebFsWriteOptions } from "../../../lib/web-runtime/web-fs";
import {
	DEFAULT_SYNC_ROOTS,
	OPTIONAL_SYNC_ROOTS,
	PERSONAL_SYNC_ALLOWLIST,
	executeSync,
	isAllowedPersonalSyncPath,
	isExcludedSyncPath,
	isSensitiveSyncPath,
	loadSyncBaseline,
	planSync,
	resolveSyncDownloadWriteOptions,
	sanitizeSettingsJsonForUpload,
	scanLocalFiles,
	validateSyncRelativePath,
	writeSyncedDownloadFile,
} from "../sync-engine";
import type { CloudDriveAdapter, RemoteFileEntry } from "../types";

function createMemoryWebFs(): {
	fs: WebFs;
	files: Map<string, Uint8Array>;
} {
	const files = new Map<string, Uint8Array>();
	const dirs = new Set<string>();

	const ensureParents = (path: string) => {
		const parts = path.split("/");
		for (let i = 1; i < parts.length; i++) {
			dirs.add(parts.slice(0, i).join("/"));
		}
	};

	const fs: WebFs = {
		async readText(path) {
			const data = files.get(path);
			return data ? new TextDecoder().decode(data) : null;
		},
		async readBytes(path) {
			const data = files.get(path);
			return data ? new Uint8Array(data) : null;
		},
		async writeBytes(path, data) {
			ensureParents(path);
			const bytes =
				typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
			files.set(path, bytes);
		},
		async exists(path) {
			return files.has(path) || dirs.has(path);
		},
		async ensureDir(path) {
			ensureParents(`${path}/_`);
		},
		async listEntries(path) {
			const prefix = `${path}/`;
			const entries = new Set<string>();
			for (const key of files.keys()) {
				if (key.startsWith(prefix)) {
					const rest = key.slice(prefix.length);
					entries.add(rest.split("/")[0]);
				}
			}
			for (const dir of dirs) {
				if (dir.startsWith(prefix)) {
					const rest = dir.slice(prefix.length);
					entries.add(rest.split("/")[0]);
				}
			}
			return Array.from(entries).sort();
		},
		async removeFile(path) {
			files.delete(path);
		},
	};

	return { fs, files };
}

function createMemoryAdapter(): {
	adapter: CloudDriveAdapter;
	remote: Map<string, { entry: RemoteFileEntry; data: Uint8Array }>;
} {
	const remote = new Map<string, { entry: RemoteFileEntry; data: Uint8Array }>();
	let seq = 1;

	const adapter: CloudDriveAdapter = {
		id: "google-drive",
		async listFiles() {
			return Array.from(remote.values()).map((v) => ({ ...v.entry }));
		},
		async downloadFile(remoteId) {
			for (const item of remote.values()) {
				if (item.entry.id === remoteId) {
					return new Uint8Array(item.data);
				}
			}
			throw new Error(`remote_not_found:${remoteId}`);
		},
		async uploadFile(path, data, options) {
			const sha = options?.sha256 ?? (await sha256Hex(data));
			const existing = remote.get(path);
			const id = existing?.entry.id ?? `rem-${seq++}`;
			const entry: RemoteFileEntry = {
				id,
				path,
				size: data.byteLength,
				modifiedTime: "2026-12-01T00:00:00Z",
				sha256: sha,
			};
			remote.set(path, { entry, data: new Uint8Array(data) });
			return entry;
		},
		async deleteFile(remoteId) {
			for (const [k, v] of remote.entries()) {
				if (v.entry.id === remoteId) {
					remote.delete(k);
					return;
				}
			}
		},
		async ensureFolder(folderPath) {
			return `folder:${folderPath}`;
		},
	};

	return { adapter, remote };
}

describe("sync-engine", () => {
	it("excludes forbidden paths and blocks path traversal", () => {
		expect(isExcludedSyncPath("work/.git/config")).toBe(true);
		expect(isExcludedSyncPath("work/node_modules/pkg/index.js")).toBe(true);
		expect(isExcludedSyncPath(".naia-sync/state-google-drive.json")).toBe(true);
		expect(isExcludedSyncPath("work/a.conflict-20261201-120000.txt")).toBe(true);
		expect(isExcludedSyncPath("work/readme.md")).toBe(false);

		expect(() => validateSyncRelativePath("../etc/passwd")).toThrow();
		expect(() => validateSyncRelativePath("/abs/path")).toThrow();
		expect(() => validateSyncRelativePath("work/bad\u0000name")).toThrow();
		expect(validateSyncRelativePath("work/ok.txt")).toBe("work/ok.txt");
	});

	it("performs 3-way bidirectional sync, persists baseline, and preserves conflicts non-destructively", async () => {
		const { fs, files } = createMemoryWebFs();
		const { adapter, remote } = createMemoryAdapter();

		await fs.writeBytes(webAdkOpfsPath("work/local-only.txt"), "hello-local");
		await adapter.uploadFile(
			"work/remote-only.txt",
			new TextEncoder().encode("hello-remote"),
		);

		// First sync: uploads local-only, downloads remote-only
		const res1 = await executeSync({
			adapter,
			webFs: fs,
			direction: "bidirectional",
			rootDirs: ["work"],
			now: () => new Date("2026-12-01T12:00:00Z"),
		});
		expect(res1.uploaded).toBe(1);
		expect(res1.downloaded).toBe(1);
		expect(res1.conflicts).toHaveLength(0);
		expect(remote.has("work/local-only.txt")).toBe(true);
		expect(await fs.readText(webAdkOpfsPath("work/remote-only.txt"))).toBe(
			"hello-remote",
		);

		const baseline = await loadSyncBaseline(fs, "google-drive");
		expect(Object.keys(baseline.entries)).toContain("work/local-only.txt");

		// Second sync with identical files: noop
		const res2 = await executeSync({
			adapter,
			webFs: fs,
			direction: "bidirectional",
			rootDirs: ["work"],
		});
		expect(res2.uploaded).toBe(0);
		expect(res2.downloaded).toBe(0);

		// Divergent edit on both sides -> non-destructive conflict copy
		await fs.writeBytes(webAdkOpfsPath("work/local-only.txt"), "local-v2");
		await adapter.uploadFile(
			"work/local-only.txt",
			new TextEncoder().encode("remote-v2"),
		);

		const res3 = await executeSync({
			adapter,
			webFs: fs,
			direction: "bidirectional",
			rootDirs: ["work"],
			now: () => new Date("2026-12-01T12:34:56Z"),
		});
		expect(res3.conflicts).toHaveLength(1);
		const conflict = res3.conflicts[0];
		expect(conflict.path).toBe("work/local-only.txt");
		expect(conflict.conflictCopyPath).toBe(
			"work/local-only.conflict-20261201-123456.txt",
		);
		// Original local file untouched
		expect(await fs.readText(webAdkOpfsPath("work/local-only.txt"))).toBe(
			"local-v2",
		);
		// Remote version saved as conflict copy
		expect(await fs.readText(webAdkOpfsPath(conflict.conflictCopyPath))).toBe(
			"remote-v2",
		);
		expect(files.size).toBeGreaterThanOrEqual(3);
	});

	it("blocks mass delete by MASS_DELETE_GUARD unless allowMassDelete is true", () => {
		const entries: Record<
			string,
			{ path: string; sha256: string; syncedAt: string }
		> = {};
		const remoteFiles: RemoteFileEntry[] = [];
		for (let i = 0; i < 12; i++) {
			const p = `work/f${i}.txt`;
			entries[p] = {
				path: p,
				sha256: `hash-${i}`,
				syncedAt: "2026-12-01T00:00:00Z",
			};
			remoteFiles.push({
				id: `id-${i}`,
				path: p,
				size: 10,
				modifiedTime: "2026-12-01T00:00:00Z",
				sha256: `hash-${i}`,
			});
		}

		const planBlocked = planSync({
			provider: "google-drive",
			direction: "bidirectional",
			localFiles: [],
			remoteFiles,
			baseline: {
				version: 1,
				provider: "google-drive",
				updatedAt: "2026-12-01T00:00:00Z",
				entries,
			},
			rootDirs: ["work"],
			propagateDeletes: true,
			allowMassDelete: false,
		});
		expect(planBlocked.massDeleteBlocked).toBe(true);
		expect(planBlocked.massDeleteReason).toContain("MASS_DELETE_GUARD");

		const planAllowed = planSync({
			provider: "google-drive",
			direction: "bidirectional",
			localFiles: [],
			remoteFiles,
			baseline: {
				version: 1,
				provider: "google-drive",
				updatedAt: "2026-12-01T00:00:00Z",
				entries,
			},
			rootDirs: ["work"],
			propagateDeletes: true,
			allowMassDelete: true,
		});
		expect(planAllowed.massDeleteBlocked).toBe(false);
		expect(planAllowed.counts["delete-remote"]).toBe(12);
	});

	it("supports AbortSignal cancellation", async () => {
		const { fs } = createMemoryWebFs();
		const { adapter } = createMemoryAdapter();
		await fs.writeBytes(webAdkOpfsPath("work/a.txt"), "a");
		const controller = new AbortController();
		controller.abort();

		const res = await executeSync({
			adapter,
			webFs: fs,
			direction: "upload",
			rootDirs: ["work"],
			signal: controller.signal,
		});
		expect(res.aborted).toBe(true);
		expect(res.uploaded).toBe(0);
	});

	it("enforces PERSONAL_SYNC_ALLOWLIST and blocks org/private/conversation/secret paths", async () => {
		expect(DEFAULT_SYNC_ROOTS).toEqual([
			"work",
			"personal/work",
			"memory-personal.json",
		]);
		expect(OPTIONAL_SYNC_ROOTS).toEqual(["naia-settings", "knowledge"]);
		expect(PERSONAL_SYNC_ALLOWLIST).toEqual([
			"work",
			"personal/work",
			"memory-personal.json",
			"naia-settings",
			"knowledge",
		]);

		// Allowed personal paths (default + opt-in)
		expect(isAllowedPersonalSyncPath("work/note.md")).toBe(true);
		expect(isAllowedPersonalSyncPath("personal/work/draft.md")).toBe(true);
		expect(isAllowedPersonalSyncPath("memory-personal.json")).toBe(true);
		expect(isAllowedPersonalSyncPath("naia-settings/config.json")).toBe(true);
		expect(isAllowedPersonalSyncPath("naia-settings/background/bg.png")).toBe(
			true,
		);
		expect(isAllowedPersonalSyncPath("naia-settings/voice/ref.wav")).toBe(true);
		expect(isAllowedPersonalSyncPath("knowledge/guide.md")).toBe(true);

		// Disallowed org / private / conversation / sensitive secret paths
		const blockedPaths = [
			"conversations/c1.json",
			"naia-settings/.keys/k.dpapi",
			"naia-settings/auth.json",
			"naia-settings/.env",
			"naia-settings/.env.local",
			"naia-settings/tokens.json",
			"naia-settings/credentials.json",
			"naia-settings/oauth-tokens.json",
			"naia-settings/client-secret.json",
			"naia-settings/private.pem",
			"naia-settings/id_ed25519",
			"orgs/nextain/doc.md",
			"org:nextain/secret.md",
			"data-private/secret.txt",
			".ssh/id_ed25519",
			"keys/private.pem",
			"secrets/token.json",
			".ax/memory.json",
			"work/orgs/leak.md",
			"work/.ssh/id_rsa",
			"work/secrets/api.key",
			"personal/other/file.txt",
		];
		for (const p of blockedPaths) {
			expect(isAllowedPersonalSyncPath(p), `expected ${p} to be blocked`).toBe(
				false,
			);
		}

		// planSync rejects disallowed rootDirs explicitly
		const emptyBaseline = {
			version: 1 as const,
			provider: "google-drive" as const,
			updatedAt: "2026-12-01T00:00:00Z",
			entries: {},
		};
		for (const badRoot of [
			"conversations",
			".keys",
			"orgs",
			"orgs/nextain",
			"org:nextain",
			"data-private",
			".ssh",
			"keys",
			"secrets",
		]) {
			expect(() =>
				planSync({
					provider: "google-drive",
					direction: "bidirectional",
					localFiles: [],
					remoteFiles: [],
					baseline: emptyBaseline,
					rootDirs: [badRoot],
				}),
			).toThrow(/sync_disallowed_root/);
		}

		// planSync filters out disallowed and unselected optional paths under default roots
		const plan = planSync({
			provider: "google-drive",
			direction: "bidirectional",
			localFiles: [
				{ path: "work/ok.md", size: 4, sha256: "h1" },
				{ path: "personal/work/ok2.md", size: 4, sha256: "h2" },
				{ path: "memory-personal.json", size: 4, sha256: "h3" },
				{ path: "conversations/chat.json", size: 10, sha256: "h4" },
				{ path: "naia-settings/prefs.json", size: 10, sha256: "h5" },
				{ path: "orgs/nextain/doc.md", size: 10, sha256: "h6" },
				{ path: "data-private/secret.txt", size: 10, sha256: "h7" },
			],
			remoteFiles: [
				{
					id: "r-bad",
					path: "orgs/nextain/remote.md",
					size: 10,
					modifiedTime: "2026-12-01T00:00:00Z",
				},
			],
			baseline: emptyBaseline,
		});
		expect(plan.items.map((i) => i.path).sort()).toEqual([
			"memory-personal.json",
			"personal/work/ok2.md",
			"work/ok.md",
		]);

		// executeSync rejects disallowed rootDirs and never uploads blocked or unselected optional local files
		const { fs } = createMemoryWebFs();
		const { adapter, remote } = createMemoryAdapter();
		await fs.writeBytes(webAdkOpfsPath("work/ok.txt"), "ok");
		await fs.writeBytes(webAdkOpfsPath("personal/work/p.txt"), "p");
		await fs.writeBytes(webAdkOpfsPath("memory-personal.json"), '{"k":1}');
		await fs.writeBytes(webAdkOpfsPath("conversations/c1.json"), "secret-chat");
		await fs.writeBytes(webAdkOpfsPath("naia-settings/s.json"), "opt-in-set");
		await fs.writeBytes(webAdkOpfsPath("orgs/nextain/doc.md"), "org-doc");
		await fs.writeBytes(webAdkOpfsPath("data-private/secret.txt"), "private");

		await expect(
			executeSync({
				adapter,
				webFs: fs,
				direction: "upload",
				rootDirs: ["conversations"],
			}),
		).rejects.toThrow(/sync_disallowed_root/);

		const res = await executeSync({
			adapter,
			webFs: fs,
			direction: "upload",
		});
		expect(res.uploaded).toBe(3);
		expect(Array.from(remote.keys()).sort()).toEqual([
			"memory-personal.json",
			"personal/work/p.txt",
			"work/ok.txt",
		]);
	});

	it("syncs opt-in naia-settings files when selected while always blocking sensitive key/credential files", async () => {
		const { fs } = createMemoryWebFs();
		const { adapter, remote } = createMemoryAdapter();

		// Safe personal settings files
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/config.json"),
			JSON.stringify({
				persona: "naia",
				voice: { provider: "edge", speed: 1.0 },
				avatar: "naia-default",
				maxTokens: 4096,
				openaiApiKey: "sk-test-must-strip",
				llmRoles: {
					main: {
						model: "gemini-2.5-pro",
						maxOutputTokens: 8192,
						api_key: "secret-nested-key",
					},
				},
			}),
		);
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/ui-config.json"),
			JSON.stringify({ theme: "dark" }),
		);
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/background/my.webp"),
			new Uint8Array([1, 2, 3, 4]),
		);
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/voice/ref.wav"),
			new Uint8Array([5, 6, 7, 8]),
		);
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/memory-facts.json"),
			JSON.stringify({ facts: ["likes coffee"] }),
		);

		// Sensitive files that must ALWAYS be excluded even when naia-settings is selected
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/.keys/k.dpapi"),
			"dpapi-blob",
		);
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/auth.json"),
			'{"accessToken":"tok"}',
		);
		await fs.writeBytes(webAdkOpfsPath("naia-settings/.env"), "API_KEY=123");
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/tokens.json"),
			'{"refresh":"r"}',
		);
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/client-secret.json"),
			'{"secret":"s"}',
		);
		await fs.writeBytes(webAdkOpfsPath("orgs/acme/a.md"), "org-secret");
		await fs.writeBytes(webAdkOpfsPath("data-private/p.txt"), "private");
		await fs.writeBytes(webAdkOpfsPath("conversations/c.json"), "chat");

		expect(isSensitiveSyncPath("naia-settings/.keys/k.dpapi")).toBe(true);
		expect(isSensitiveSyncPath("naia-settings/auth.json")).toBe(true);
		expect(isSensitiveSyncPath("naia-settings/.env")).toBe(true);
		expect(isSensitiveSyncPath("naia-settings/tokens.json")).toBe(true);
		expect(isSensitiveSyncPath("naia-settings/client-secret.json")).toBe(true);
		expect(isSensitiveSyncPath("naia-settings/config.json")).toBe(false);
		expect(isExcludedSyncPath("naia-settings/.keys/k.dpapi")).toBe(true);
		expect(isExcludedSyncPath("naia-settings/auth.json")).toBe(true);

		// Default scan (without naia-settings) skips naia-settings entirely
		const defaultScan = await scanLocalFiles(fs);
		expect(defaultScan.files).toHaveLength(0);

		// Opt-in scan with naia-settings includes only safe settings files
		const optInScan = await scanLocalFiles(fs, ["naia-settings"]);
		expect(optInScan.files.map((f) => f.path).sort()).toEqual([
			"naia-settings/background/my.webp",
			"naia-settings/config.json",
			"naia-settings/memory-facts.json",
			"naia-settings/ui-config.json",
			"naia-settings/voice/ref.wav",
		]);

		// Execute upload sync with naia-settings opted in
		const res = await executeSync({
			adapter,
			webFs: fs,
			direction: "upload",
			rootDirs: ["naia-settings"],
		});
		expect(res.uploaded).toBe(5);
		expect(Array.from(remote.keys()).sort()).toEqual([
			"naia-settings/background/my.webp",
			"naia-settings/config.json",
			"naia-settings/memory-facts.json",
			"naia-settings/ui-config.json",
			"naia-settings/voice/ref.wav",
		]);

		// Verify uploaded config.json was sanitized (no API keys leaked to cloud)
		const uploadedConfigRaw = remote.get("naia-settings/config.json")?.data;
		expect(uploadedConfigRaw).toBeDefined();
		const uploadedConfig = JSON.parse(
			new TextDecoder().decode(uploadedConfigRaw),
		);
		expect(uploadedConfig.openaiApiKey).toBeUndefined();
		expect(uploadedConfig.llmRoles.main.api_key).toBeUndefined();
		expect(uploadedConfig.persona).toBe("naia");
		expect(uploadedConfig.voice).toEqual({ provider: "edge", speed: 1.0 });
		expect(uploadedConfig.avatar).toBe("naia-default");
		expect(uploadedConfig.maxTokens).toBe(4096);
		expect(uploadedConfig.llmRoles.main.model).toBe("gemini-2.5-pro");
		expect(uploadedConfig.llmRoles.main.maxOutputTokens).toBe(8192);
	});

	it("sanitizes sensitive keys in naia-settings/config.json and llm.json while preserving token limits and settings", () => {
		const raw = new TextEncoder().encode(
			JSON.stringify({
				persona: "naia",
				voice: "ko-KR",
				avatar: "naia",
				maxTokens: 2048,
				maxOutputTokens: 4096,
				tokenLimit: 128000,
				openaiApiKey: "sk-openai",
				anthropicApiKey: "sk-ant",
				geminiApiKey: "AIza-gem",
				api_key: "raw-key",
				accessToken: "acc-tok",
				refresh_token: "ref-tok",
				clientSecret: "cli-sec",
				password: "pw",
				llmRoles: {
					main: {
						model: "gemini-2.5-pro",
						bearerToken: "bearer-123",
					},
				},
			}),
		);

		const sanitizedBytes = sanitizeSettingsJsonForUpload(
			"naia-settings/config.json",
			raw,
		);
		expect(sanitizedBytes).not.toBeNull();
		const sanitized = JSON.parse(
			new TextDecoder().decode(sanitizedBytes ?? undefined),
		);
		expect(sanitized).toEqual({
			persona: "naia",
			voice: "ko-KR",
			avatar: "naia",
			maxTokens: 2048,
			maxOutputTokens: 4096,
			tokenLimit: 128000,
			llmRoles: {
				main: {
					model: "gemini-2.5-pro",
				},
			},
		});

		// llm.json is also sanitized
		const llmSanitizedBytes = sanitizeSettingsJsonForUpload(
			"naia-settings/llm.json",
			raw,
		);
		expect(llmSanitizedBytes).not.toBeNull();
		const llmSanitized = JSON.parse(
			new TextDecoder().decode(llmSanitizedBytes ?? undefined),
		);
		expect(llmSanitized.openaiApiKey).toBeUndefined();
		expect(llmSanitized.maxTokens).toBe(2048);

		// Non-settings JSON is returned unchanged
		const untouched = sanitizeSettingsJsonForUpload("work/config.json", raw);
		expect(untouched).toBe(raw);
	});

	it("fails closed on malformed settings JSON containing API keys during sanitize, scan, and upload", async () => {
		const brokenPayload = '{ "apiKey": "sk-secret", broken';
		const brokenBytes = new TextEncoder().encode(brokenPayload);

		// 1. Pure sanitizer must fail closed (return null, never original bytes)
		const sanitizedConfig = sanitizeSettingsJsonForUpload(
			"naia-settings/config.json",
			brokenBytes,
		);
		expect(sanitizedConfig).toBeNull();
		expect(sanitizedConfig).not.toBe(brokenBytes);

		const sanitizedLlm = sanitizeSettingsJsonForUpload(
			"naia-settings/llm.json",
			brokenBytes,
		);
		expect(sanitizedLlm).toBeNull();

		// Non-target files still return original bytes reference unchanged
		const untouchedWork = sanitizeSettingsJsonForUpload(
			"work/broken.json",
			brokenBytes,
		);
		expect(untouchedWork).toBe(brokenBytes);

		// 2. scanLocalFiles must exclude malformed settings JSON and increment skippedCount
		const { fs } = createMemoryWebFs();
		const { adapter, remote } = createMemoryAdapter();
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/config.json"),
			brokenPayload,
		);
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/llm.json"),
			brokenPayload,
		);
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/ui-config.json"),
			JSON.stringify({ theme: "dark" }),
		);

		const scan = await scanLocalFiles(fs, ["naia-settings"]);
		expect(scan.files.map((f) => f.path)).toEqual([
			"naia-settings/ui-config.json",
		]);
		expect(scan.skippedCount).toBeGreaterThanOrEqual(2);

		// 3. executeSync must never upload malformed settings JSON to the cloud adapter
		const res = await executeSync({
			adapter,
			webFs: fs,
			direction: "upload",
			rootDirs: ["naia-settings"],
		});
		expect(res.uploaded).toBe(1);
		expect(res.skipped).toBeGreaterThanOrEqual(2);
		expect(remote.has("naia-settings/config.json")).toBe(false);
		expect(remote.has("naia-settings/llm.json")).toBe(false);
		expect(remote.has("naia-settings/ui-config.json")).toBe(true);

		// 4. TOCTOU defense: if config.json becomes malformed between scan and upload, executeSync still blocks upload
		const { fs: toctouFs } = createMemoryWebFs();
		const { adapter: toctouAdapter, remote: toctouRemote } =
			createMemoryAdapter();
		const configOpfsPath = webAdkOpfsPath("naia-settings/config.json");
		await toctouFs.writeBytes(
			configOpfsPath,
			JSON.stringify({ persona: "naia", apiKey: "sk-initial" }),
		);
		let configReadCount = 0;
		const originalReadBytes = toctouFs.readBytes!.bind(toctouFs);
		toctouFs.readBytes = async (path: string) => {
			if (path === configOpfsPath) {
				configReadCount++;
				if (configReadCount >= 2) {
					return brokenBytes;
				}
			}
			return originalReadBytes(path);
		};

		const toctouRes = await executeSync({
			adapter: toctouAdapter,
			webFs: toctouFs,
			direction: "upload",
			rootDirs: ["naia-settings"],
		});
		expect(toctouRes.uploaded).toBe(0);
		expect(toctouRes.skipped).toBeGreaterThanOrEqual(1);
		expect(toctouRemote.has("naia-settings/config.json")).toBe(false);
	});

	it("treats existing Cloud ADK folder as canonical on initial sync without polluting cloud with OPFS seed files", async () => {
		const { fs } = createMemoryWebFs();
		const { adapter, remote } = createMemoryAdapter();

		// Fresh browser OPFS has default seed files
		await fs.writeBytes(
			webAdkOpfsPath("memory-personal.json"),
			JSON.stringify({ name: "default-opfs-seed" }),
		);
		await fs.writeBytes(
			webAdkOpfsPath("work/welcome-seed.md"),
			"fresh opfs welcome",
		);

		// Existing Cloud ADK folder already has real user data
		await adapter.uploadFile(
			"memory-personal.json",
			new TextEncoder().encode(JSON.stringify({ name: "cloud-canonical-luke" })),
		);
		await adapter.uploadFile(
			"work/real-project.md",
			new TextEncoder().encode("real cloud project"),
		);

		const res = await executeSync({
			adapter,
			webFs: fs,
			direction: "bidirectional",
			rootDirs: ["work", "memory-personal.json"],
			initialSyncStrategy: "cloud-canonical",
			remoteFolder: "Documents/luke-adk",
		});

		expect(res.conflicts).toHaveLength(0);
		expect(res.uploaded).toBe(0);
		expect(res.downloaded).toBe(2);
		// Cloud overwrote OPFS memory-personal.json
		expect(await fs.readText(webAdkOpfsPath("memory-personal.json"))).toContain(
			"cloud-canonical-luke",
		);
		expect(await fs.readText(webAdkOpfsPath("work/real-project.md"))).toBe(
			"real cloud project",
		);
		// Fresh OPFS seed file was NOT uploaded to existing Cloud ADK folder
		expect(remote.has("work/welcome-seed.md")).toBe(false);

		const baseline = await loadSyncBaseline(fs, "google-drive");
		expect(baseline.remoteFolder).toBe("Documents/luke-adk");
	});

	it("uploads OPFS files normally when connecting to a new empty cloud folder even under cloud-canonical strategy", async () => {
		const { fs } = createMemoryWebFs();
		const { adapter, remote } = createMemoryAdapter();

		await fs.writeBytes(webAdkOpfsPath("work/init.md"), "new folder init");

		const res = await executeSync({
			adapter,
			webFs: fs,
			direction: "bidirectional",
			rootDirs: ["work"],
			initialSyncStrategy: "cloud-canonical",
			remoteFolder: "NaiaADK-New",
		});

		expect(res.uploaded).toBe(1);
		expect(res.downloaded).toBe(0);
		expect(remote.has("work/init.md")).toBe(true);
	});

	it("resets baseline when remoteFolder changes so attaching to another existing ADK folder uses cloud-canonical", async () => {
		const { fs } = createMemoryWebFs();
		const { adapter } = createMemoryAdapter();

		// First sync against Folder A
		await fs.writeBytes(webAdkOpfsPath("work/note.md"), "folder-a-note");
		await executeSync({
			adapter,
			webFs: fs,
			direction: "bidirectional",
			rootDirs: ["work"],
			initialSyncStrategy: "cloud-canonical",
			remoteFolder: "FolderA",
		});

		// Now switch to Folder B which already has different content for work/note.md
		const { adapter: adapterB } = createMemoryAdapter();
		await adapterB.uploadFile(
			"work/note.md",
			new TextEncoder().encode("folder-b-canonical"),
		);

		const resB = await executeSync({
			adapter: adapterB,
			webFs: fs,
			direction: "bidirectional",
			rootDirs: ["work"],
			initialSyncStrategy: "cloud-canonical",
			remoteFolder: "FolderB",
		});

		expect(resB.conflicts).toHaveLength(0);
		expect(resB.downloaded).toBe(1);
		expect(await fs.readText(webAdkOpfsPath("work/note.md"))).toBe(
			"folder-b-canonical",
		);
	});

	it("passes explicit CAS preconditions when downloading canonical .ax/ paths and leaves regular paths unpinned", async () => {
		const schedPath = webAdkOpfsPath(".ax/schedule.json");
		const ledgerPath = webAdkOpfsPath(".ax/work-ledger.json");
		const regularPath = webAdkOpfsPath("work/note.md");

		expect(resolveSyncDownloadWriteOptions(schedPath, undefined)).toEqual({
			ifNoneMatch: "*",
		});
		expect(resolveSyncDownloadWriteOptions(schedPath, null)).toEqual({
			ifNoneMatch: "*",
		});
		expect(resolveSyncDownloadWriteOptions(ledgerPath, "abc123sha")).toEqual({
			expectedEtag: "abc123sha",
		});
		expect(resolveSyncDownloadWriteOptions(regularPath, "abc123sha")).toBeUndefined();
		expect(resolveSyncDownloadWriteOptions(regularPath, undefined)).toBeUndefined();

		const calls: Array<{
			path: string;
			opts: WebFsWriteOptions | undefined;
		}> = [];
		const { fs } = createMemoryWebFs();
		const spyWriteBytes = vi.fn(
			async (
				path: string,
				data: string | Uint8Array,
				opts?: WebFsWriteOptions,
			) => {
				calls.push({ path, opts });
				await fs.writeBytes(path, data, opts);
			},
		);
		const trackedFs: WebFs = {
			...fs,
			writeBytes: spyWriteBytes,
		};

		const payload = new TextEncoder().encode('{"version":1,"items":[]}\n');
		await writeSyncedDownloadFile(trackedFs, schedPath, payload, undefined);
		await writeSyncedDownloadFile(trackedFs, schedPath, payload, "etag-local-v1");
		await writeSyncedDownloadFile(trackedFs, regularPath, payload, "etag-ignored");

		expect(calls).toEqual([
			{ path: schedPath, opts: { ifNoneMatch: "*" } },
			{ path: schedPath, opts: { expectedEtag: "etag-local-v1" } },
			{ path: regularPath, opts: undefined },
		]);
		expect(spyWriteBytes).toHaveBeenNthCalledWith(3, regularPath, payload);
	});
});

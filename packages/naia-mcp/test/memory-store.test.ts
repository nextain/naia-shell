import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryStore } from "../src/memory-store.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-mcp-mem-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			await fs.rm(dir, { recursive: true, force: true });
		}
	}
});

describe("MemoryStore (PRD §6.1 D3 A안)", () => {
	it("isolates personal vs org:nextain namespaces with 0o600 files and persists across restarts", async () => {
		const stateDir = await makeTempDir();
		let nowMs = 1_700_000_000_000;
		const store = await MemoryStore.create({ stateDir, now: () => nowMs });

		await store.saveMemory({
			namespace: "personal",
			content: "Personal note about home coffee beans",
			tags: ["coffee"],
		});
		nowMs += 1000;
		await store.saveMemory({
			namespace: "org:nextain",
			content: "Company decision: Phase 2b uses MCP stdio protocol",
			tags: ["architecture", "mcp"],
		});

		const personalFile = path.join(stateDir, "memory-personal.json");
		const orgFile = path.join(stateDir, "memory-org-nextain.json");
		const pStat = await fs.stat(personalFile);
		const oStat = await fs.stat(orgFile);
		expect(pStat.mode & 0o777).toBe(0o600);
		expect(oStat.mode & 0o777).toBe(0o600);

		// Restart store from disk
		const reloaded = await MemoryStore.create({ stateDir, now: () => nowMs + 2000 });
		const orgHits = await reloaded.searchMemory({
			query: "coffee",
			namespace: "org:nextain",
		});
		expect(orgHits).toHaveLength(0);

		const personalHits = await reloaded.searchMemory({
			query: "coffee",
			namespace: "personal",
		});
		expect(personalHits).toHaveLength(1);
		expect(personalHits[0].namespace).toBe("personal");

		const mcpHits = await reloaded.searchMemory({
			query: "MCP stdio protocol",
			namespace: "org:nextain",
		});
		expect(mcpHits).toHaveLength(1);
		expect(mcpHits[0].content).toContain("Phase 2b");
	});

	it("rejects invalid org namespace IDs", async () => {
		const stateDir = await makeTempDir();
		const store = await MemoryStore.create({ stateDir });
		await expect(
			store.saveMemory({ namespace: "org:../evil", content: "bad" }),
		).rejects.toThrow();
		await expect(
			store.saveMemory({ namespace: "org:UPPER", content: "bad" }),
		).rejects.toThrow();
	});

	it("masks secrets (sk-, AIza, ghp_, Bearer, PRIVATE KEY) before persistence", async () => {
		const stateDir = await makeTempDir();
		const store = await MemoryStore.create({ stateDir });

		const fakeSk = `${"sk"}-projFakeSecretToken9876543210`;
		const fakeAiza = `${"AIza"}SyFakeGoogleApiKey1234567890`;
		const fakeGhp = `${"ghp"}_FakeGithubToken1234567890abcd`;
		const fakeBearer = `${"Bearer"} eyJhbGciOiJIUzI1NiJ9.fake.payload`;
		const fakePem = `-----${"BEGIN PRIVATE KEY"}-----\nMIIEvAIBADANBgkqhkiG9w0\n-----END PRIVATE KEY-----`;

		const saved = await store.saveMemory({
			namespace: "org:nextain",
			content: `keys: ${fakeSk} | ${fakeAiza} | ${fakeGhp} | ${fakeBearer}\n${fakePem}`,
		});

		expect(saved.content).not.toContain("projFakeSecretToken");
		expect(saved.content).not.toContain("SyFakeGoogleApiKey");
		expect(saved.content).not.toContain("FakeGithubToken");
		expect(saved.content).not.toContain("eyJhbGciOiJIUzI1NiJ9");
		expect(saved.content).not.toContain("MIIEvAIBADANBgkqhkiG9w0");
		expect(saved.content).toContain("[REDACTED]");

		const rawDisk = await fs.readFile(path.join(stateDir, "memory-org-nextain.json"), "utf8");
		expect(rawDisk).not.toContain("projFakeSecretToken");
		expect(rawDisk).not.toContain("MIIEvAIBADANBgkqhkiG9w0");
	});

	it("exportOrgSyncBundle excludes personal and data-private/ entries (0 leaks) and supports idempotent import", async () => {
		const stateDir = await makeTempDir();
		let nowMs = 1_700_000_000_000;
		const store = await MemoryStore.create({ stateDir, now: () => nowMs });

		await store.saveMemory({
			namespace: "personal",
			content: "Personal family schedule",
		});
		await store.saveMemory({
			namespace: "org:nextain",
			content: "Leaked private contract from data-private",
			sourcePath: "/home/user/workspace/data-private/contract.md",
		});
		await store.saveMemory({
			namespace: "org:nextain",
			content: "Shared company architecture decision",
			sourcePath: "docs/architecture.md",
		});

		// Also tamper org disk file to inject a personal record and a data-private record directly,
		// verifying exportOrgSyncBundle enforces filtering even on dirty storage.
		const orgFile = path.join(stateDir, "memory-org-nextain.json");
		const parsed = JSON.parse(await fs.readFile(orgFile, "utf8")) as {
			version: number;
			namespace: string;
			entries: Array<Record<string, unknown>>;
		};
		parsed.entries.push(
			{
				id: "injected-personal",
				namespace: "personal",
				content: "Injected personal secret",
				tags: [],
				createdAt: nowMs,
				updatedAt: nowMs,
			},
			{
				id: "injected-private-path",
				namespace: "org:nextain",
				content: "Injected data-private item",
				sourcePath: "data-private/notes.md",
				tags: [],
				createdAt: nowMs,
				updatedAt: nowMs,
			},
		);
		await fs.writeFile(orgFile, JSON.stringify(parsed), { mode: 0o600 });

		const reloaded = await MemoryStore.create({ stateDir, now: () => nowMs + 5000 });
		const bundle = await reloaded.exportOrgSyncBundle("org:nextain");

		expect(bundle.namespace).toBe("org:nextain");
		expect(bundle.entries).toHaveLength(1);
		expect(bundle.entries[0].content).toBe("Shared company architecture decision");
		expect(bundle.entries.some((e) => e.namespace === "personal")).toBe(false);
		expect(
			bundle.entries.some((e) => (e.sourcePath ?? "").includes("data-private")),
		).toBe(false);

		// Export on personal namespace must be rejected
		await expect(reloaded.exportOrgSyncBundle("personal")).rejects.toThrow();

		// Idempotent import into a second store
		const stateDir2 = await makeTempDir();
		const store2 = await MemoryStore.create({ stateDir: stateDir2 });
		const firstImport = await store2.importOrgSyncBundle(bundle);
		expect(firstImport.imported).toBe(1);
		expect(firstImport.skipped).toBe(0);

		const secondImport = await store2.importOrgSyncBundle(bundle);
		expect(secondImport.imported).toBe(0);
		expect(secondImport.skipped).toBe(1);
	});
});

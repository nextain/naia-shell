import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { AxStore } from "../src/ax-store.js";
import { computeCrc32, KbStore } from "../src/kb-store.js";
import { MemoryStore } from "../src/memory-store.js";
import { McpProtocolServer } from "../src/protocol.js";
import { SkillRouter } from "../src/skill-router.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-mcp-doc-res-"));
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

interface ZipInputEntry {
	name: string;
	data: Buffer;
	method?: 0 | 8;
	flags?: number;
	crcOverride?: number;
}

function buildTestZip(entries: ZipInputEntry[]): Buffer {
	const localParts: Buffer[] = [];
	const centralParts: Buffer[] = [];
	let offset = 0;

	for (const entry of entries) {
		const nameBuf = Buffer.from(entry.name, "utf8");
		const method = entry.method ?? 8;
		const flags = entry.flags ?? 0;
		const crc = (entry.crcOverride ?? computeCrc32(entry.data)) >>> 0;
		const payload = method === 8 ? zlib.deflateRawSync(entry.data) : entry.data;

		const localHeader = Buffer.alloc(30);
		localHeader.writeUInt32LE(0x04034b50, 0);
		localHeader.writeUInt16LE(20, 4);
		localHeader.writeUInt16LE(flags, 6);
		localHeader.writeUInt16LE(method, 8);
		localHeader.writeUInt32LE(crc, 14);
		localHeader.writeUInt32LE(payload.length, 18);
		localHeader.writeUInt32LE(entry.data.length, 22);
		localHeader.writeUInt16LE(nameBuf.length, 26);
		localHeader.writeUInt16LE(0, 28);

		localParts.push(localHeader, nameBuf, payload);

		const centralHeader = Buffer.alloc(46);
		centralHeader.writeUInt32LE(0x02014b50, 0);
		centralHeader.writeUInt16LE(20, 4);
		centralHeader.writeUInt16LE(20, 6);
		centralHeader.writeUInt16LE(flags, 8);
		centralHeader.writeUInt16LE(method, 10);
		centralHeader.writeUInt32LE(crc, 16);
		centralHeader.writeUInt32LE(payload.length, 20);
		centralHeader.writeUInt32LE(entry.data.length, 24);
		centralHeader.writeUInt16LE(nameBuf.length, 28);
		centralHeader.writeUInt16LE(0, 30);
		centralHeader.writeUInt16LE(0, 32);
		centralHeader.writeUInt32LE(offset, 42);

		centralParts.push(centralHeader, nameBuf);
		offset += localHeader.length + nameBuf.length + payload.length;
	}

	const cdBuf = Buffer.concat(centralParts);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(cdBuf.length, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20);

	return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe("MemoryStore deleteMemory & namespace listing", () => {
	it("deletes by id within target namespace only and handles not-found cleanly", async () => {
		const stateDir = await makeTempDir();
		const store = await MemoryStore.create({ stateDir });

		await store.saveMemory({ id: "m1", namespace: "personal", content: "Personal note" });
		await store.saveMemory({ id: "m1", namespace: "org:acme", content: "Org note" });
		await store.saveMemory({ id: "m2", namespace: "personal", content: "Keep me" });

		const del = await store.deleteMemory({ id: "m1", namespace: "personal" });
		expect(del).toEqual({ deleted: true, id: "m1", namespace: "personal", remaining: 1 });

		const missing = await store.deleteMemory({ id: "does-not-exist", namespace: "personal" });
		expect(missing).toEqual({
			deleted: false,
			id: "does-not-exist",
			namespace: "personal",
			remaining: 1,
		});

		const personalEntries = await store.listEntries("personal");
		expect(personalEntries.map((e) => e.id)).toEqual(["m2"]);

		const orgEntries = await store.listEntries("org:acme");
		expect(orgEntries.map((e) => e.id)).toEqual(["m1"]);

		const namespaces = await store.listNamespaces();
		expect(namespaces).toEqual(["org:acme", "personal"]);
	});

	it("serializes concurrent deleteMemory and saveMemory mutations per namespace without resurrection", async () => {
		const stateDir = await makeTempDir();
		const store = await MemoryStore.create({ stateDir });

		await store.saveMemory({ id: "c1", content: "Entry 1" });
		await store.saveMemory({ id: "c2", content: "Entry 2" });
		await store.saveMemory({ id: "c3", content: "Entry 3" });

		const [del1, del2] = await Promise.all([
			store.deleteMemory({ id: "c1" }),
			store.deleteMemory({ id: "c2" }),
		]);
		expect(del1.deleted).toBe(true);
		expect(del2.deleted).toBe(true);

		const afterDeletes = await store.listEntries();
		expect(afterDeletes.map((e) => e.id)).toEqual(["c3"]);

		const saved = await Promise.all([
			store.saveMemory({ id: "s1", content: "Concurrent save 1" }),
			store.saveMemory({ id: "s2", content: "Concurrent save 2" }),
			store.saveMemory({ id: "s3", content: "Concurrent save 3" }),
			store.saveMemory({ id: "s4", content: "Concurrent save 4" }),
		]);
		expect(saved).toHaveLength(4);

		const afterSaves = await store.listEntries();
		expect(afterSaves.map((e) => e.id).sort()).toEqual(["c3", "s1", "s2", "s3", "s4"]);
	});

	it("serializes concurrent deleteMemory and importOrgSyncBundle without resurrecting deleted entries", async () => {
		const stateDir = await makeTempDir();
		const store = await MemoryStore.create({ stateDir });

		await store.saveMemory({ id: "e1", namespace: "org:team1", content: "Team entry 1" });
		await store.saveMemory({ id: "e2", namespace: "org:team1", content: "Team entry 2" });

		const now = Date.now();
		const bundle = {
			version: 1 as const,
			namespace: "org:team1",
			exportedAt: now,
			entries: [
				{
					id: "e3",
					namespace: "org:team1",
					content: "Imported team entry 3",
					tags: ["sync"],
					createdAt: now,
					updatedAt: now,
				},
			],
		};

		const [delRes, importRes] = await Promise.all([
			store.deleteMemory({ id: "e1", namespace: "org:team1" }),
			store.importOrgSyncBundle(bundle),
		]);

		expect(delRes.deleted).toBe(true);
		expect(importRes.namespace).toBe("org:team1");
		expect(importRes.imported).toBe(1);

		const finalEntries = await store.listEntries("org:team1");
		const finalIds = finalEntries.map((e) => e.id).sort();
		expect(finalIds).not.toContain("e1");
		expect(finalIds).toEqual(["e2", "e3"]);
	});
});

describe("KbStore readDocument (.md/.txt/.json/.docx/.hwpx & ZIP safety)", () => {
	it("computes standard IEEE 802.3 CRC-32 check vector in pure TypeScript", () => {
		expect(computeCrc32(Buffer.from("123456789"))).toBe(0xcbf43926);
	});
	it("reads plain text, valid .docx, and valid .hwpx with entity decoding and secret masking", async () => {
		const root = await makeTempDir();
		const wsDir = path.join(root, "ws");
		await fs.mkdir(wsDir, { recursive: true });

		const mdPath = path.join(wsDir, "note.md");
		const txtPath = path.join(wsDir, "plain.txt");
		const jsonPath = path.join(wsDir, "data.json");
		const docxPath = path.join(wsDir, "report.docx");
		const hwpxPath = path.join(wsDir, "plan.hwpx");

		await fs.writeFile(mdPath, "# Title\n\nAPI key sk-test_fake_99999999\n", "utf8");
		await fs.writeFile(txtPath, "Simple text file content.", "utf8");
		await fs.writeFile(jsonPath, JSON.stringify({ status: "ok", count: 3 }), "utf8");

		const docxXml = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			"<w:document><w:body>",
			"<w:p><w:r><w:t>Hello &amp; Welcome &lt;DOCX&gt;</w:t></w:r></w:p>",
			"<w:p><w:r><w:t>Second paragraph &#x2713;</w:t></w:r></w:p>",
			"</w:body></w:document>",
		].join("");
		const docxXmlBuf = Buffer.from(docxXml, "utf8");
		const docxZipBuf = buildTestZip([{ name: "word/document.xml", data: docxXmlBuf, method: 8 }]);
		const expectedDocxCrc = computeCrc32(docxXmlBuf);
		expect(expectedDocxCrc).not.toBe(0);
		expect(docxZipBuf.readUInt32LE(14)).toBe(expectedDocxCrc);
		const docxCdOffset = docxZipBuf.readUInt32LE(docxZipBuf.length - 6);
		expect(docxZipBuf.readUInt32LE(docxCdOffset + 16)).toBe(expectedDocxCrc);
		await fs.writeFile(docxPath, docxZipBuf);

		const sec0 = "<hs:sec><hp:p><hp:t>첫 번째 섹션</hp:t></hp:p></hs:sec>";
		const sec2 = "<hs:sec><hp:p><hp:t>세 번째 섹션</hp:t></hp:p></hs:sec>";
		const sec10 = "<hs:sec><hp:p><hp:t>열 번째 섹션</hp:t></hp:p></hs:sec>";
		const sec10Buf = Buffer.from(sec10, "utf8");
		const hwpxZipBuf = buildTestZip([
			{ name: "Contents/section10.xml", data: sec10Buf, method: 8 },
			{ name: "Contents/section0.xml", data: Buffer.from(sec0, "utf8"), method: 0 },
			{ name: "Contents/section2.xml", data: Buffer.from(sec2, "utf8"), method: 8 },
		]);
		const expectedSec10Crc = computeCrc32(sec10Buf);
		expect(expectedSec10Crc).not.toBe(0);
		expect(hwpxZipBuf.readUInt32LE(14)).toBe(expectedSec10Crc);
		const hwpxCdOffset = hwpxZipBuf.readUInt32LE(hwpxZipBuf.length - 6);
		expect(hwpxZipBuf.readUInt32LE(hwpxCdOffset + 16)).toBe(expectedSec10Crc);
		await fs.writeFile(hwpxPath, hwpxZipBuf);

		const kb = new KbStore({ workspaceAllow: [wsDir] });

		const mdDoc = await kb.readDocument(mdPath);
		expect(mdDoc.format).toBe("md");
		expect(mdDoc.content).toContain("[REDACTED]");
		expect(mdDoc.content).not.toContain("sk-test_fake_99999999");

		const txtDoc = await kb.readDocument(txtPath);
		expect(txtDoc.format).toBe("txt");
		expect(txtDoc.content).toBe("Simple text file content.");

		const jsonDoc = await kb.readDocument(jsonPath);
		expect(jsonDoc.format).toBe("json");
		expect(jsonDoc.content).toContain('"status":"ok"');

		const docxDoc = await kb.readDocument(docxPath);
		expect(docxDoc.format).toBe("docx");
		expect(docxDoc.content).toContain("Hello & Welcome <DOCX>");
		expect(docxDoc.content).toContain("Second paragraph ✓");

		const hwpxDoc = await kb.readDocument(hwpxPath);
		expect(hwpxDoc.format).toBe("hwpx");
		const idx0 = hwpxDoc.content.indexOf("첫 번째 섹션");
		const idx2 = hwpxDoc.content.indexOf("세 번째 섹션");
		const idx10 = hwpxDoc.content.indexOf("열 번째 섹션");
		expect(idx0).toBeGreaterThanOrEqual(0);
		expect(idx2).toBeGreaterThan(idx0);
		expect(idx10).toBeGreaterThan(idx2);
	});

	it("rejects ZIP bombs, path-traversal ZIP entries, encrypted ZIPs, symlink escapes, and sensitive paths", async () => {
		const root = await makeTempDir();
		const wsDir = path.join(root, "ws");
		const outsideDir = path.join(root, "outside");
		await fs.mkdir(path.join(wsDir, "data-private"), { recursive: true });
		await fs.mkdir(outsideDir, { recursive: true });

		// 3 MiB repetitive XML compresses to a few KiB -> triggers 2 MiB maxOutputLength cap
		const bombXml = `<w:document>${"A".repeat(3 * 1024 * 1024)}</w:document>`;
		const bombPath = path.join(wsDir, "bomb.docx");
		await fs.writeFile(
			bombPath,
			buildTestZip([{ name: "word/document.xml", data: Buffer.from(bombXml, "utf8"), method: 8 }]),
		);

		const traversalPath = path.join(wsDir, "traversal.docx");
		await fs.writeFile(
			traversalPath,
			buildTestZip([
				{ name: "../evil.xml", data: Buffer.from("<x/>", "utf8"), method: 0 },
				{ name: "word/document.xml", data: Buffer.from("<w:document/>", "utf8"), method: 0 },
			]),
		);

		const encryptedPath = path.join(wsDir, "encrypted.docx");
		await fs.writeFile(
			encryptedPath,
			buildTestZip([
				{ name: "word/document.xml", data: Buffer.from("<w:document/>", "utf8"), method: 0, flags: 1 },
			]),
		);

		const badCrcXml = Buffer.from("<w:document><w:body><w:p><w:r><w:t>Tampered</w:t></w:r></w:p></w:body></w:document>", "utf8");
		const badCrcPath = path.join(wsDir, "bad-crc.docx");
		await fs.writeFile(
			badCrcPath,
			buildTestZip([
				{
					name: "word/document.xml",
					data: badCrcXml,
					method: 8,
					crcOverride: (computeCrc32(badCrcXml) ^ 0x1) >>> 0,
				},
			]),
		);

		const privateDoc = path.join(wsDir, "data-private", "secret.txt");
		await fs.writeFile(privateDoc, "private", "utf8");

		const outsideDoc = path.join(outsideDir, "outside.txt");
		await fs.writeFile(outsideDoc, "outside", "utf8");
		const escapedLink = path.join(wsDir, "link.txt");
		await fs.symlink(outsideDoc, escapedLink);

		const kb = new KbStore({ workspaceAllow: [wsDir] });

		await expect(kb.readDocument(bombPath)).rejects.toThrow(/2 MiB/i);
		await expect(kb.readDocument(traversalPath)).rejects.toThrow(/Unsafe ZIP entry/i);
		await expect(kb.readDocument(encryptedPath)).rejects.toThrow(/Encrypted ZIP/i);
		await expect(kb.readDocument(badCrcPath)).rejects.toThrow(/CRC-32/i);
		await expect(kb.readDocument(privateDoc)).rejects.toThrow(/sensitive/i);
		await expect(kb.readDocument(escapedLink)).rejects.toThrow(/escapes/i);
	});
});

describe("MCP resources/list and resources/read", () => {
	it("lists and reads memory, skill index, and KB resources and returns -32602 on invalid URIs", async () => {
		const root = await makeTempDir();
		const stateDir = path.join(root, "state");
		const wsDir = path.join(root, "ws");
		const skillsDir = path.join(root, "skills");
		await fs.mkdir(wsDir, { recursive: true });
		await fs.mkdir(path.join(skillsDir, "triage"), { recursive: true });

		await fs.writeFile(path.join(wsDir, "guide.md"), "# Guide\n\nResource body text.\n", "utf8");
		await fs.writeFile(
			path.join(skillsDir, "triage", "SKILL.md"),
			"# Triage\n\nSort incoming issues.\n",
			"utf8",
		);

		const memoryStore = await MemoryStore.create({ stateDir });
		await memoryStore.saveMemory({ id: "m1", content: "Saved fact", namespace: "personal" });
		const kbStore = new KbStore({ workspaceAllow: [wsDir] });
		const axStore = await AxStore.create({ stateDir });
		const skillRouter = new SkillRouter({
			skillRoots: [{ dir: skillsDir, trustLevel: "workspace" }],
		});

		const server = new McpProtocolServer({
			memoryStore,
			kbStore,
			axStore,
			skillRouter,
		});

		const listRes = await server.handleMessage({
			jsonrpc: "2.0",
			id: 1,
			method: "resources/list",
		});
		const resources = (listRes?.result as { resources: Array<{ uri: string }> }).resources;
		const uris = resources.map((r) => r.uri);
		expect(uris).toContain("naia://memory/personal");
		expect(uris).toContain("naia://skills/index");
		expect(uris).toContain("naia://kb/0/guide.md");

		const memRead = await server.handleMessage({
			jsonrpc: "2.0",
			id: 2,
			method: "resources/read",
			params: { uri: "naia://memory/personal" },
		});
		const memText = (memRead?.result as { contents: Array<{ text: string }> }).contents[0].text;
		expect(memText).toContain("Saved fact");

		const skillRead = await server.handleMessage({
			jsonrpc: "2.0",
			id: 3,
			method: "resources/read",
			params: { uri: "naia://skills/index" },
		});
		const skillText = (skillRead?.result as { contents: Array<{ text: string }> }).contents[0].text;
		expect(skillText).toContain('"id":"triage"');
		expect(skillText).not.toContain(root);

		const kbRead = await server.handleMessage({
			jsonrpc: "2.0",
			id: 4,
			method: "resources/read",
			params: { uri: "naia://kb/0/guide.md" },
		});
		const kbText = (kbRead?.result as { contents: Array<{ text: string }> }).contents[0].text;
		expect(kbText).toContain("Resource body text.");

		// Missing org namespace returns JSON-RPC -32602; existing org namespace succeeds
		const missingOrgRes = await server.handleMessage({
			jsonrpc: "2.0",
			id: 5,
			method: "resources/read",
			params: { uri: "naia://memory/org:missing" },
		});
		expect(missingOrgRes?.error?.code).toBe(-32602);

		await memoryStore.saveMemory({
			id: "org-1",
			namespace: "org:existing",
			content: "Existing org knowledge",
		});
		const existingOrgRes = await server.handleMessage({
			jsonrpc: "2.0",
			id: 6,
			method: "resources/read",
			params: { uri: "naia://memory/org:existing" },
		});
		expect(existingOrgRes?.error).toBeUndefined();
		const existingOrgText = (existingOrgRes?.result as { contents: Array<{ text: string }> })
			.contents[0].text;
		expect(existingOrgText).toContain("Existing org knowledge");

		// Invalid / escaped / unknown URIs -> JSON-RPC -32602
		const invalidUris = [
			"naia://unknown/foo",
			"naia://memory/invalid..ns",
			"naia://memory/org:missing",
			"naia://kb/0/../secret.md",
			"naia://kb/99/guide.md",
			"naia://kb/0/missing.md",
		];
		for (let i = 0; i < invalidUris.length; i++) {
			const res = await server.handleMessage({
				jsonrpc: "2.0",
				id: 10 + i,
				method: "resources/read",
				params: { uri: invalidUris[i] },
			});
			expect(res?.error?.code).toBe(-32602);
		}
	});
});

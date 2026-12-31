import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
	createCapacitorDocumentHostBridge,
	createInMemoryDocumentHostBridge,
	validateHostDocumentKey,
} from "../src/document-bridge.js";
import type { HostDocumentKey } from "../src/types.js";

function toBase64(text: string): string {
	return Buffer.from(text, "utf8").toString("base64");
}

function sha256(text: string): string {
	return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

describe("capacitor-native-bridge document-bridge", () => {
	describe("validateHostDocumentKey", () => {
		it("accepts valid host, local, and new keys", () => {
			expect(validateHostDocumentKey("host:abc123:def456")).toBe(true);
			expect(validateHostDocumentKey("local:basehash:session-1")).toBe(true);
			expect(validateHostDocumentKey("new:session-uuid-1")).toBe(true);
		});

		it("preserves raw UTF-8 NFC vs NFD keys without normalization", () => {
			const nfcKey = `host:${"한글".normalize("NFC")}:base1` as HostDocumentKey;
			const nfdKey = `host:${"한글".normalize("NFD")}:base1` as HostDocumentKey;
			expect(nfcKey).not.toBe(nfdKey);
			expect(validateHostDocumentKey(nfcKey)).toBe(true);
			expect(validateHostDocumentKey(nfdKey)).toBe(true);
		});

		it("rejects malformed or empty keys", () => {
			for (const bad of [
				"",
				"host:onlyone",
				"host:a:b:c",
				"host::base",
				"local:base:",
				"new:",
				"new:a:b",
				"other:a:b",
				"new:bad\0key",
				"new:bad\nkey",
			]) {
				expect(validateHostDocumentKey(bad)).toBe(false);
			}
		});
	});

	describe("createCapacitorDocumentHostBridge", () => {
		it("fails closed when NaiaDocumentHost plugin is absent", async () => {
			const bridge = createCapacitorDocumentHostBridge({});
			expect(await bridge.openFile()).toBeNull();
			expect(
				await bridge.saveCopy({
					docKey: "new:doc-1",
					fileName: "a.docx",
					mimeType: "application/octet-stream",
					bytesBase64: toBase64("hello"),
				}),
			).toEqual({
				ok: false,
				confirmed: false,
				error: "document_host_unavailable",
			});
			expect(
				await bridge.shareFile({
					docKey: "new:doc-1",
					fileName: "a.docx",
					mimeType: "application/octet-stream",
					bytesBase64: toBase64("hello"),
				}),
			).toEqual({
				ok: false,
				error: "document_host_unavailable",
			});
			expect(await bridge.draftSync.probe()).toEqual({ supported: false });
			expect(await bridge.draftSync.list()).toEqual([]);
			expect(await bridge.draftSync.get("new:doc-1")).toBeNull();
			expect(
				await bridge.draftSync.put({
					docKey: "new:doc-1",
					fileName: "a.docx",
					mimeType: "application/octet-stream",
					bytesBase64: toBase64("hello"),
					baseSha256: sha256("hello"),
					updatedAtIso: "2026-12-31T00:00:00.000Z",
				}),
			).toEqual({ ok: false });
			expect(await bridge.draftSync.discard("new:doc-1")).toEqual({
				ok: false,
			});
		});

		it("delegates cleanly to NaiaDocumentHost plugin when present", async () => {
			const draftSyncList = vi.fn(async () => ({
				candidates: [
					{
						docKey: "new:doc-1" as HostDocumentKey,
						fileName: "report.hwpx",
						baseSha256: sha256("v1"),
						draftSha256: sha256("v1"),
						updatedAtIso: "2026-12-31T00:00:00.000Z",
						matchesOriginal: true,
					},
				],
			}));
			const bridge = createCapacitorDocumentHostBridge({
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						NaiaDocumentHost: {
							draftSyncProbe: async () => ({
								supported: true,
								maxBytes: 1024,
							}),
							draftSyncList,
						},
					},
				},
			});
			expect(await bridge.draftSync.probe()).toEqual({
				supported: true,
				maxBytes: 1024,
			});
			const listed = await bridge.draftSync.list({ keyPrefix: "new:" });
			expect(listed).toHaveLength(1);
			expect(listed[0]?.matchesOriginal).toBe(true);
			expect(draftSyncList).toHaveBeenCalledWith({ keyPrefix: "new:" });
		});
	});

	describe("createInMemoryDocumentHostBridge (v1.1 invariants)", () => {
		it("preserves matchesOriginal: true drafts in list() and isolates exact NFC vs NFD docKeys", async () => {
			const bridge = createInMemoryDocumentHostBridge();
			const nfcKey =
				`host:${"보고서".normalize("NFC")}:${sha256("orig")}` as HostDocumentKey;
			const nfdKey =
				`host:${"보고서".normalize("NFD")}:${sha256("orig")}` as HostDocumentKey;

			const put1 = await bridge.draftSync.put({
				docKey: nfcKey,
				fileName: "보고서.hwpx",
				mimeType: "application/hwp+zip",
				bytesBase64: toBase64("orig"),
				baseSha256: sha256("orig"),
				updatedAtIso: "2026-12-31T00:01:00.000Z",
			});
			expect(put1).toEqual({ ok: true, docRevision: 1 });

			const put2 = await bridge.draftSync.put({
				docKey: nfdKey,
				fileName: "보고서.hwpx",
				mimeType: "application/hwp+zip",
				bytesBase64: toBase64("edited"),
				baseSha256: sha256("orig"),
				updatedAtIso: "2026-12-31T00:02:00.000Z",
			});
			expect(put2).toEqual({ ok: true, docRevision: 1 });

			const all = await bridge.draftSync.list();
			expect(all).toHaveLength(2);
			const nfcCandidate = all.find((c) => c.docKey === nfcKey);
			const nfdCandidate = all.find((c) => c.docKey === nfdKey);
			expect(nfcCandidate?.matchesOriginal).toBe(true);
			expect(nfdCandidate?.matchesOriginal).toBe(false);

			// Discarding NFC key removes ONLY NFC key, never NFD key
			expect(await bridge.draftSync.discard(nfcKey)).toEqual({ ok: true });
			expect(await bridge.draftSync.get(nfcKey)).toBeNull();
			expect(await bridge.draftSync.get(nfdKey)).not.toBeNull();
		});

		it("retains temp draft on unconfirmed saveCopy and clears only exact docKey on confirmed saveCopy", async () => {
			let shouldConfirm = false;
			const bridge = createInMemoryDocumentHostBridge({
				confirmSave: () => shouldConfirm,
			});

			const keyA = "local:baseA:sess-a" as HostDocumentKey;
			const keyB = "local:baseA:sess-b" as HostDocumentKey;

			const r1 = await bridge.draftSync.put({
				docKey: keyA,
				fileName: "a.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: toBase64("draft-a-1"),
				baseSha256: sha256("base-a"),
				updatedAtIso: "2026-12-31T00:00:00.000Z",
			});
			const r2 = await bridge.draftSync.put({
				docKey: keyA,
				fileName: "a.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: toBase64("draft-a-2"),
				baseSha256: sha256("base-a"),
				updatedAtIso: "2026-12-31T00:01:00.000Z",
			});
			expect(r1.docRevision).toBe(1);
			expect(r2.docRevision).toBe(2);

			await bridge.draftSync.put({
				docKey: keyB,
				fileName: "b.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: toBase64("draft-b"),
				baseSha256: sha256("base-b"),
				updatedAtIso: "2026-12-31T00:01:00.000Z",
			});

			// Unconfirmed save (picker cancel / download unconfirmed) preserves draft
			const unconfirmed = await bridge.saveCopy({
				docKey: keyA,
				fileName: "a.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: toBase64("draft-a-2"),
				docRevision: 2,
			});
			expect(unconfirmed).toEqual({
				ok: false,
				confirmed: false,
				error: "save_unconfirmed",
			});
			expect(await bridge.draftSync.get(keyA)).not.toBeNull();

			// Confirmed save increments docRevision and clears ONLY keyA
			shouldConfirm = true;
			const confirmed = await bridge.saveCopy({
				docKey: keyA,
				fileName: "a.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: toBase64("draft-a-2"),
				docRevision: 2,
			});
			expect(confirmed.ok).toBe(true);
			expect(confirmed.confirmed).toBe(true);
			expect(confirmed.docRevision).toBe(3);
			expect(await bridge.draftSync.get(keyA)).toBeNull();
			expect(await bridge.draftSync.get(keyB)).not.toBeNull();
		});
	});
});

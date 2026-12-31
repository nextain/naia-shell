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

		it("passes through docRevision returned by native draftSyncGet plugin", async () => {
			const docKey = "local:baseNative:sess-native" as HostDocumentKey;
			const nativePayload = {
				docKey,
				fileName: "native.hwpx",
				mimeType: "application/hwp+zip",
				bytesBase64: toBase64("native-draft"),
				baseSha256: sha256("orig"),
				updatedAtIso: "2026-12-31T02:00:00.000Z",
				docRevision: 7,
			};
			const draftSyncGet = vi.fn(async () => nativePayload);
			const bridge = createCapacitorDocumentHostBridge({
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						NaiaDocumentHost: {
							draftSyncGet,
						},
					},
				},
			});

			const result = await bridge.draftSync.get(docKey);
			expect(draftSyncGet).toHaveBeenCalledWith({ docKey });
			expect(result).toEqual(nativePayload);
			expect(result?.docRevision).toBe(7);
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

		it("preserves a newer concurrent draft written while saveCopy confirmation is pending", async () => {
			let resolveConfirm!: (value: boolean) => void;
			const confirmPromise = new Promise<boolean>((resolve) => {
				resolveConfirm = resolve;
			});

			const bridge = createInMemoryDocumentHostBridge({
				confirmSave: () => confirmPromise,
			});

			const docKey = "local:baseRace:sess-race" as HostDocumentKey;
			const v1Base64 = toBase64("draft-v1-content");
			const v2Base64 = toBase64("draft-v2-newer-content");

			const putV1 = await bridge.draftSync.put({
				docKey,
				fileName: "contract.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: v1Base64,
				baseSha256: sha256("orig"),
				updatedAtIso: "2026-12-31T01:00:00.000Z",
			});
			expect(putV1).toEqual({ ok: true, docRevision: 1 });

			// Start saveCopy(v1) while confirmation is deferred
			const savePromise = bridge.saveCopy({
				docKey,
				fileName: "contract.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: v1Base64,
				docRevision: putV1.docRevision,
			});

			// Yield a microtask so saveCopy reaches confirmSave, then write a newer v2 draft
			await Promise.resolve();
			const putV2 = await bridge.draftSync.put({
				docKey,
				fileName: "contract.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: v2Base64,
				baseSha256: sha256("orig"),
				updatedAtIso: "2026-12-31T01:00:05.000Z",
			});
			expect(putV2).toEqual({ ok: true, docRevision: 2 });

			// Now confirm the earlier v1 saveCopy
			resolveConfirm(true);
			const saveRes = await savePromise;
			expect(saveRes.ok).toBe(true);
			expect(saveRes.confirmed).toBe(true);
			expect(typeof saveRes.docRevision).toBe("number");

			// The newer v2 draft MUST still be intact (not deleted by v1's confirmed save)
			const remaining = await bridge.draftSync.get(docKey);
			expect(remaining).not.toBeNull();
			expect(remaining?.bytesBase64).toBe(v2Base64);
		});

		it("storing newer draft and saving older version preserves newer draft in draftSync.get()", async () => {
			const bridge = createInMemoryDocumentHostBridge({
				confirmSave: () => true,
			});

			const docKey = "local:baseOlderSave:sess-older" as HostDocumentKey;
			const newerDraftBase64 = toBase64("newer draft");
			const olderVersionBase64 = toBase64("older version");

			const putRes = await bridge.draftSync.put({
				docKey,
				fileName: "proposal.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: newerDraftBase64,
				baseSha256: sha256("orig"),
				updatedAtIso: "2026-12-31T01:10:00.000Z",
			});
			expect(putRes).toEqual({ ok: true, docRevision: 1 });

			const saveRes = await bridge.saveCopy({
				docKey,
				fileName: "proposal.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: olderVersionBase64,
				docRevision: putRes.docRevision,
			});
			expect(saveRes.ok).toBe(true);
			expect(saveRes.confirmed).toBe(true);

			// Because saved bytes ("older version") do not match stored draft ("newer draft"),
			// the unsaved newer draft MUST remain intact with its exact docRevision.
			const remaining = await bridge.draftSync.get(docKey);
			expect(remaining).not.toBeNull();
			expect(remaining?.bytesBase64).toBe(newerDraftBase64);
			expect(remaining?.docRevision).toBe(putRes.docRevision);
		});

		it("returns authoritative monotonic docRevision from draftSync.get() across put() updates", async () => {
			const bridge = createInMemoryDocumentHostBridge();
			const docKey = "local:baseRev:sess-rev" as HostDocumentKey;

			const put1 = await bridge.draftSync.put({
				docKey,
				fileName: "spec.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: toBase64("rev-1-content"),
				baseSha256: sha256("orig"),
				updatedAtIso: "2026-12-31T02:10:00.000Z",
			});
			expect(put1.ok).toBe(true);
			expect(typeof put1.docRevision).toBe("number");

			const got1 = await bridge.draftSync.get(docKey);
			expect(got1).not.toBeNull();
			expect(got1?.docRevision).toBe(put1.docRevision);

			const put2 = await bridge.draftSync.put({
				docKey,
				fileName: "spec.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				bytesBase64: toBase64("rev-2-content"),
				baseSha256: sha256("orig"),
				updatedAtIso: "2026-12-31T02:11:00.000Z",
			});
			expect(put2.ok).toBe(true);
			expect(typeof put2.docRevision).toBe("number");
			expect(put2.docRevision!).toBeGreaterThan(put1.docRevision!);

			const got2 = await bridge.draftSync.get(docKey);
			expect(got2).not.toBeNull();
			expect(got2?.docRevision).toBe(put2.docRevision);
		});

		it("rejects malformed base64 cleanly without relying on Node Buffer", async () => {
			const bridge = createInMemoryDocumentHostBridge();
			const docKey = "new:malformed-b64" as HostDocumentKey;
			expect(
				await bridge.draftSync.put({
					docKey,
					fileName: "bad.docx",
					mimeType: "application/octet-stream",
					bytesBase64: "!!!not-valid-base64!!!",
					baseSha256: sha256("orig"),
					updatedAtIso: "2026-12-31T01:00:00.000Z",
				}),
			).toEqual({ ok: false });

			expect(
				await bridge.saveCopy({
					docKey,
					fileName: "bad.docx",
					mimeType: "application/octet-stream",
					bytesBase64: "abc",
				}),
			).toEqual({
				ok: false,
				confirmed: false,
				error: "invalid_base64",
			});
		});
	});
});

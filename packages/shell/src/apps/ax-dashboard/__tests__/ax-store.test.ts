import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import { downloadAxFile } from "../ax-download";
import {
	AX_AGENTS_MD_REL_PATH,
	AX_ALLOWED_PREFIXES,
	AX_DOCS_DIR,
	AX_DOC_MAX_BYTES,
	AX_SCHEDULE_REL_PATH,
	AX_SYNC_CHANNEL_NAME,
	AX_VIBE_DIR,
	acknowledgeReminder,
	appendDocRefToAgentsMd,
	checkDueReminders,
	completeScheduleItem,
	createWebPreviewFromDoc,
	deleteAxDoc,
	deleteScheduleItem,
	ensureAxSeedData,
	guessAxFileMimeType,
	isBinaryAxFileName,
	isDocReflectedInAgentsMd,
	listAxFiles,
	listScheduleItems,
	readAgentsMdSummary,
	readAxDoc,
	readAxFileBytes,
	readScheduleStore,
	sanitizeUploadedFileName,
	subscribeAxWorkspaceChanges,
	uploadAxFile,
	upsertScheduleItem,
	validateAxRelativePath,
	writeAxDoc,
} from "../ax-store";
import { executeAxTool } from "../ax-tools";

describe("ax-store", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});

	afterEach(() => {
		setWebFsForTests(null);
		vi.unstubAllGlobals();
	});

	it("seeds initial OPFS structure with work/index.md and does not seed welcome.md", async () => {
		await ensureAxSeedData(fs);
		const store = await readScheduleStore(fs);
		expect(store.version).toBe(1);
		expect(store.agentId).toBe("naia");
		expect(store.items).toEqual([]);

		const indexContent = await readAxDoc("work/index.md", fs);
		expect(indexContent).not.toBeNull();
		const docs = await listAxFiles("docs", undefined, fs);
		expect(docs.map((d) => d.name)).not.toContain("welcome.md");
	});

	it("supports schedule CRUD, status transitions, and corrupted JSON recovery", async () => {
		const created = await upsertScheduleItem(
			{
				title: "매일 오전 9시 일일 보고",
				kind: "routine",
				start: "2026-11-28T09:00",
				repeat: "daily",
				reminderMinutesBefore: 10,
				docPath: "work/docs/일일보고.md",
				memo: "핵심 지표 정리",
			},
			fs,
			new Date("2026-11-28T08:00:00"),
		);
		expect(created.id).toBeTruthy();
		expect(created.docPath).toBe("work/docs/일일보고.md");

		const updated = await upsertScheduleItem(
			{
				id: created.id,
				title: "매일 오전 9시 일일 보고 (수정)",
				start: "2026-11-28T09:00",
				repeat: "daily",
			},
			fs,
		);
		expect(updated.title).toBe("매일 오전 9시 일일 보고 (수정)");

		const completed = await completeScheduleItem(created.id, "done", fs);
		expect(completed.status).toBe("done");

		expect(await deleteScheduleItem(created.id, fs)).toBe(true);
		expect((await listScheduleItems({}, fs)).length).toBe(0);

		// Corrupted JSON recovers cleanly
		await fs.writeBytes(`naia-adk/${AX_SCHEDULE_REL_PATH}`, "{broken-json");
		const recovered = await readScheduleStore(fs);
		expect(recovered.items).toEqual([]);
	});

	it("handles recurring daily/weekly schedule filters and reminder triggers", async () => {
		const daily = await upsertScheduleItem(
			{
				title: "아침 스탠드업",
				kind: "routine",
				start: "2026-11-25T09:00",
				repeat: "daily",
				reminderMinutesBefore: 10,
			},
			fs,
		);
		await upsertScheduleItem(
			{
				title: "주간 회고",
				kind: "routine",
				start: "2026-11-21T15:00", // Saturday
				repeat: "weekly",
				reminderMinutesBefore: 0,
			},
			fs,
		);

		// 2026-11-28 is Saturday
		const todayItems = await listScheduleItems(
			{ scope: "today", now: new Date("2026-11-28T08:00:00") },
			fs,
		);
		expect(todayItems.map((i) => i.title)).toEqual([
			"주간 회고",
			"아침 스탠드업",
		]);

		// Before reminder window (08:45) -> not due yet
		expect(
			checkDueReminders(todayItems, new Date("2026-11-28T08:45:00")),
		).toHaveLength(0);

		// At 08:50 (10 minutes before 09:00) -> daily reminder fires
		const due = checkDueReminders(todayItems, new Date("2026-11-28T08:50:00"));
		expect(due).toHaveLength(1);
		expect(due[0].item.id).toBe(daily.id);
		expect(due[0].minutesUntilStart).toBe(10);

		// Acknowledge prevents duplicate trigger for same occurrence
		await acknowledgeReminder(daily.id, due[0].occurrenceKey, fs);
		const afterAck = await listScheduleItems({}, fs);
		expect(
			checkDueReminders(afterAck, new Date("2026-11-28T08:55:00")),
		).toHaveLength(0);
	});

	it("blocks path traversal, absolute paths, hidden files, and oversized docs", async () => {
		expect(() => validateAxRelativePath("../secret.txt")).toThrow();
		expect(() => validateAxRelativePath("/etc/passwd")).toThrow();
		expect(() => validateAxRelativePath("work/docs/../../etc/passwd")).toThrow();
		expect(() => validateAxRelativePath("work/docs/.env")).toThrow();
		expect(() => validateAxRelativePath("work\\docs\\a.md")).toThrow();
		expect(() =>
			validateAxRelativePath("ax/schedule.json", {
				allowedPrefixes: [AX_DOCS_DIR, AX_VIBE_DIR],
			}),
		).toThrow();

		await expect(
			writeAxDoc("work/docs/too-big.md", "a".repeat(AX_DOC_MAX_BYTES + 1), fs),
		).rejects.toThrow(/ax_doc_too_large/);
	});

	it("preserves exact uploaded filenames (Korean, spaces, dots) without opaque codes", async () => {
		expect(sanitizeUploadedFileName("2026 양평 AX 교육 기획안_v2.md")).toBe(
			"2026 양평 AX 교육 기획안_v2.md",
		);
		expect(sanitizeUploadedFileName("C:\\Users\\alice\\회의록 (최종).txt")).toBe(
			"회의록 (최종).txt",
		);
		expect(() => sanitizeUploadedFileName(".hidden")).toThrow();

		const first = await uploadAxFile(
			"양평 AX 커리큘럼.md",
			"# 양평 AX 커리큘럼\n- 1교시\n- 2교시",
			"docs",
			undefined,
			fs,
		);
		expect(first.fileName).toBe("양평 AX 커리큘럼.md");
		expect(first.path).toBe("work/docs/양평 AX 커리큘럼.md");

		// Duplicate filename gets readable suffix instead of opaque P1/P2
		const second = await uploadAxFile(
			"양평 AX 커리큘럼.md",
			"# 수정본",
			"docs",
			undefined,
			fs,
		);
		expect(second.fileName).toBe("양평 AX 커리큘럼 (2).md");
		expect(second.path).toBe("work/docs/양평 AX 커리큘럼 (2).md");

		expect(await readAxDoc(first.path, fs)).toContain("양평 AX 커리큘럼");
		await deleteAxDoc(second.path, fs);
		expect(await readAxDoc(second.path, fs)).toBeNull();
	});

	it("reflects approved docs into AGENTS.md and converts docs into interactive web previews", async () => {
		const uploaded = await uploadAxFile(
			"팀 주간 브리핑.md",
			"# 팀 주간 브리핑\n- 일정 점검\n- 문서 보강",
			"docs",
			undefined,
			fs,
		);
		const before = await readAgentsMdSummary(fs);
		expect(before.exists).toBe(false);
		expect(isDocReflectedInAgentsMd(uploaded.path, uploaded.fileName, before)).toBe(
			false,
		);

		const reflected = await appendDocRefToAgentsMd(
			uploaded.path,
			"핵심 브리핑 자료",
			fs,
		);
		expect(reflected.updated).toBe(true);

		const after = await readAgentsMdSummary(fs);
		expect(after.exists).toBe(true);
		expect(isDocReflectedInAgentsMd(uploaded.path, uploaded.fileName, after)).toBe(
			true,
		);
		expect(await fs.readText(`naia-adk/${AX_AGENTS_MD_REL_PATH}`)).toContain(
			uploaded.path,
		);

		const preview = await createWebPreviewFromDoc(uploaded.path, fs);
		expect(preview.path).toBe("work/vibe/팀 주간 브리핑.html");
		expect(preview.html).toContain("<!DOCTYPE html>");
		expect(preview.html).toContain("팀 주간 브리핑");
	});

	it("serializes concurrent writes and broadcasts sync events via BroadcastChannel", async () => {
		const received: unknown[] = [];
		const channels = new Set<FakeBroadcastChannel>();
		class FakeBroadcastChannel {
			name: string;
			onmessage: ((ev: MessageEvent) => void) | null = null;
			constructor(name: string) {
				this.name = name;
				channels.add(this);
			}
			postMessage(data: unknown) {
				for (const ch of channels) {
					if (ch !== this && ch.name === this.name) {
						ch.onmessage?.({ data } as MessageEvent);
					}
				}
			}
			close() {
				channels.delete(this);
			}
		}
		vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);

		const unsubscribe = subscribeAxWorkspaceChanges((ev) => received.push(ev));

		await Promise.all([
			upsertScheduleItem({ title: "일정 A", start: "2026-11-28T10:00" }, fs),
			upsertScheduleItem({ title: "일정 B", start: "2026-11-28T11:00" }, fs),
			upsertScheduleItem({ title: "일정 C", start: "2026-11-28T12:00" }, fs),
		]);

		unsubscribe();

		const items = await listScheduleItems({}, fs);
		expect(items).toHaveLength(3);
		expect(received.length).toBe(3);
		expect(
			(received[0] as { scope?: string; path?: string }).path,
		).toBe(AX_SCHEDULE_REL_PATH);
		expect(AX_SYNC_CHANNEL_NAME).toBe("naia-ax-sync");
	});

	it("executes all 6 skill_ax_* tools against OPFS", async () => {
		const upsertRes = await executeAxTool(
			"skill_ax_schedule_upsert",
			{
				title: "오전 보고",
				kind: "routine",
				start: "2026-11-28T09:00",
				repeat: "daily",
			},
			{ fs },
		);
		expect(upsertRes.isError).toBeUndefined();
		const createdId = JSON.parse(upsertRes.output).item.id as string;

		const listRes = await executeAxTool("skill_ax_schedule_list", {}, { fs });
		expect(JSON.parse(listRes.output).count).toBe(1);

		const doneRes = await executeAxTool(
			"skill_ax_schedule_complete",
			{ id: createdId, status: "done" },
			{ fs },
		);
		expect(JSON.parse(doneRes.output).item.status).toBe("done");

		const writeRes = await executeAxTool(
			"skill_ax_doc_write",
			{ path: "work/docs/노트.md", content: "# 노트\n내용" },
			{ fs },
		);
		expect(writeRes.isError).toBeUndefined();

		const docListRes = await executeAxTool(
			"skill_ax_doc_list",
			{ scope: "docs", query: "노트" },
			{ fs },
		);
		expect(JSON.parse(docListRes.output).count).toBe(1);

		const readRes = await executeAxTool(
			"skill_ax_doc_read",
			{ path: "work/docs/노트.md" },
			{ fs },
		);
		expect(readRes.output).toBe("# 노트\n내용");
	});

	it("reads exact binary bytes (.hwpx) and triggers 1-click download preserving original filename", async () => {
		const hwpxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xff, 0x01]);
		const uploaded = await uploadAxFile(
			"공문서_원본양식.hwpx",
			hwpxBytes,
			"docs",
			undefined,
			fs,
		);
		expect(isBinaryAxFileName(uploaded.fileName)).toBe(true);
		expect(guessAxFileMimeType(uploaded.fileName)).toBe("application/hwp+zip");
		expect(guessAxFileMimeType("보고서.md")).toBe("text/markdown;charset=utf-8");

		const readBack = await readAxFileBytes(uploaded.path, fs);
		expect(readBack).not.toBeNull();
		expect(readBack?.fileName).toBe("공문서_원본양식.hwpx");
		expect(readBack?.mimeType).toBe("application/hwp+zip");
		expect(Array.from(readBack?.bytes ?? [])).toEqual(Array.from(hwpxBytes));

		// Listing binary files reports exact byte size without garbled preview
		const listed = await listAxFiles("docs", "공문서", fs);
		expect(listed).toHaveLength(1);
		expect(listed[0].size).toBe(hwpxBytes.byteLength);
		expect(listed[0].preview).toContain("바이너리 파일");

		// Stub DOM anchor + URL.createObjectURL for downloadAxFile verification
		let clickedDownload = "";
		let clickedHref = "";
		let createdBlob: Blob | null = null;
		const fakeAnchor = {
			href: "",
			download: "",
			rel: "",
			style: { display: "" },
			click: vi.fn(() => {
				clickedDownload = fakeAnchor.download;
				clickedHref = fakeAnchor.href;
			}),
			remove: vi.fn(),
		};
		vi.stubGlobal("document", {
			createElement: vi.fn(() => fakeAnchor),
			body: { appendChild: vi.fn() },
		});
		const createObjectURL = vi.fn((blob: Blob) => {
			createdBlob = blob;
			return "blob:ax-test-hwpx";
		});
		const revokeObjectURL = vi.fn();
		vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

		const dl = await downloadAxFile(uploaded.path, fs);
		expect(dl).toEqual({
			path: "work/docs/공문서_원본양식.hwpx",
			fileName: "공문서_원본양식.hwpx",
			size: hwpxBytes.byteLength,
		});
		expect(createObjectURL).toHaveBeenCalledTimes(1);
		expect((createdBlob as Blob | null)?.type).toBe("application/hwp+zip");
		expect(clickedDownload).toBe("공문서_원본양식.hwpx");
		expect(clickedHref).toBe("blob:ax-test-hwpx");
		expect(fakeAnchor.click).toHaveBeenCalledTimes(1);
		expect(fakeAnchor.remove).toHaveBeenCalledTimes(1);

		await expect(downloadAxFile("work/docs/missing.hwpx", fs)).rejects.toThrow(
			/ax_doc_not_found/,
		);
	});

	it("normalizes /workspace/ prefix and allows work/, projects/, ax/ while still rejecting traversal and host absolute paths", async () => {
		const { createHwpxFromMarkdown } = await import("../ax-hwp");
		const { webAdkOpfsPath } = await import(
			"../../../lib/web-runtime/web-adk-path"
		);

		// Seed a valid HWPX file at work/foo.hwpx
		const hwpx = createHwpxFromMarkdown("# 테스트 공문\n\n본문 내용입니다.");
		await fs.writeBytes(webAdkOpfsPath("work/foo.hwpx"), hwpx.bytes);

		// skill_ax_doc_read & skill_ax_hwp_read accept /workspace/work/foo.hwpx and work/foo.hwpx
		for (const p of ["/workspace/work/foo.hwpx", "work/foo.hwpx", "./work/foo.hwpx", "/work/foo.hwpx"]) {
			const docRes = await executeAxTool("skill_ax_doc_read", { path: p }, { fs });
			expect(docRes.isError).toBeUndefined();
			expect(docRes.output).toContain("테스트 공문");

			const hwpRes = await executeAxTool("skill_ax_hwp_read", { path: p }, { fs });
			expect(hwpRes.isError).toBeUndefined();
			const parsed = JSON.parse(hwpRes.output) as { path: string; markdown: string };
			expect(parsed.path).toBe("work/foo.hwpx");
			expect(parsed.markdown).toContain("테스트 공문");
		}

		// STILL reject traversal, host absolute paths, and null bytes
		for (const badPath of [
			"../etc/passwd",
			"/etc/passwd",
			"/workspace/../etc/passwd",
			"work/docs/../../etc/passwd",
			"work/foo\0.md",
		]) {
			const r1 = await executeAxTool("skill_ax_doc_read", { path: badPath }, { fs });
			expect(r1.isError).toBe(true);
			expect(r1.output).toContain("ax_invalid_path");

			const r2 = await executeAxTool("skill_ax_hwp_read", { path: badPath }, { fs });
			expect(r2.isError).toBe(true);
			expect(r2.output).toContain("ax_invalid_path");
		}

		// skill_ax_doc_write accepts projects/summary.md, /workspace/projects/summary.md, work/project-a/summary.md, and ax/notes.md
		const writeProjects = await executeAxTool(
			"skill_ax_doc_write",
			{ path: "projects/summary.md", content: "# Project Summary\nV1" },
			{ fs },
		);
		expect(writeProjects.isError).toBeUndefined();
		expect(JSON.parse(writeProjects.output).path).toBe("projects/summary.md");
		expect(await fs.readText(webAdkOpfsPath("projects/summary.md"))).toBe(
			"# Project Summary\nV1",
		);

		const writeWsProjects = await executeAxTool(
			"skill_ax_doc_write",
			{ path: "/workspace/projects/summary.md", content: "# Project Summary\nV2" },
			{ fs },
		);
		expect(writeWsProjects.isError).toBeUndefined();
		expect(JSON.parse(writeWsProjects.output).path).toBe("projects/summary.md");
		expect(await fs.readText(webAdkOpfsPath("projects/summary.md"))).toBe(
			"# Project Summary\nV2",
		);

		const writeWorkSub = await executeAxTool(
			"skill_ax_doc_write",
			{ path: "work/project-a/summary.md", content: "# Project A" },
			{ fs },
		);
		expect(writeWorkSub.isError).toBeUndefined();
		expect(JSON.parse(writeWorkSub.output).path).toBe("work/project-a/summary.md");
		expect(await fs.readText(webAdkOpfsPath("work/project-a/summary.md"))).toBe(
			"# Project A",
		);

		const writeAx = await executeAxTool(
			"skill_ax_doc_write",
			{ path: "/workspace/ax/notes.md", content: "# AX Notes" },
			{ fs },
		);
		expect(writeAx.isError).toBeUndefined();
		expect(JSON.parse(writeAx.output).path).toBe("ax/notes.md");
		expect(await fs.readText(webAdkOpfsPath("ax/notes.md"))).toBe("# AX Notes");
	});

	it("auto-normalizes docs/ and vibe/ aliases to work/docs/ and work/vibe/ while preserving traversal and control-char guards", async () => {
		const { createHwpxFromMarkdown } = await import("../ax-hwp");
		const { webAdkOpfsPath } = await import(
			"../../../lib/web-runtime/web-adk-path"
		);

		const opts = { allowedPrefixes: AX_ALLOWED_PREFIXES };
		expect(validateAxRelativePath("docs/sample.hwp", opts)).toBe(
			"work/docs/sample.hwp",
		);
		expect(validateAxRelativePath("/workspace/docs/sample.hwp", opts)).toBe(
			"work/docs/sample.hwp",
		);
		expect(validateAxRelativePath("./docs/sample.hwp", opts)).toBe(
			"work/docs/sample.hwp",
		);
		expect(validateAxRelativePath("/docs/sample.hwp", opts)).toBe(
			"work/docs/sample.hwp",
		);
		expect(validateAxRelativePath("docs", opts)).toBe("work/docs");
		expect(validateAxRelativePath("vibe/app.html", opts)).toBe(
			"work/vibe/app.html",
		);
		expect(validateAxRelativePath("/workspace/vibe/명단.xlsx", opts)).toBe(
			"work/vibe/명단.xlsx",
		);
		expect(validateAxRelativePath("/vibe/명단.xlsx", opts)).toBe(
			"work/vibe/명단.xlsx",
		);
		expect(validateAxRelativePath("vibe", opts)).toBe("work/vibe");

		// Traversal, backslash, control chars, hidden files, and non-matching prefixes remain rejected
		for (const badPath of [
			"docs/../secret.txt",
			"/workspace/docs/../secret.txt",
			"/docs/../secret.txt",
			"vibe/../secret.txt",
			"docs\\sample.hwp",
			"docs/sample\x00.hwp",
			"docs/sample\n.hwp",
			"docs/.env",
			"docs2/sample.hwp",
			"vibes/app.html",
		]) {
			expect(() => validateAxRelativePath(badPath, opts)).toThrow(
				/ax_invalid_path/,
			);
		}
		expect(() =>
			validateAxRelativePath("docs/sample.hwp", {
				allowedPrefixes: [AX_VIBE_DIR],
			}),
		).toThrow(/ax_invalid_path/);

		// End-to-end tool verification (skill_ax_hwp_read, skill_ax_doc_read, skill_ax_doc_write)
		const hwpx = createHwpxFromMarkdown("# 공모 안내문\n\n지원 자격 안내입니다.");
		await fs.writeBytes(webAdkOpfsPath("work/docs/공모안내문.hwpx"), hwpx.bytes);

		for (const aliasPath of [
			"docs/공모안내문.hwpx",
			"/workspace/docs/공모안내문.hwpx",
		]) {
			const hwpRes = await executeAxTool(
				"skill_ax_hwp_read",
				{ path: aliasPath },
				{ fs },
			);
			expect(hwpRes.isError).toBeUndefined();
			const parsed = JSON.parse(hwpRes.output) as {
				path: string;
				markdown: string;
			};
			expect(parsed.path).toBe("work/docs/공모안내문.hwpx");
			expect(parsed.markdown).toContain("공모 안내문");

			const docRes = await executeAxTool(
				"skill_ax_doc_read",
				{ path: aliasPath },
				{ fs },
			);
			expect(docRes.isError).toBeUndefined();
			expect(docRes.output).toContain("공모 안내문");
		}

		const writeVibe = await executeAxTool(
			"skill_ax_doc_write",
			{ path: "vibe/app.html", content: "<h1>Vibe App</h1>" },
			{ fs },
		);
		expect(writeVibe.isError).toBeUndefined();
		expect(JSON.parse(writeVibe.output).path).toBe("work/vibe/app.html");
		expect(await fs.readText(webAdkOpfsPath("work/vibe/app.html"))).toBe(
			"<h1>Vibe App</h1>",
		);

		const badToolRes = await executeAxTool(
			"skill_ax_doc_read",
			{ path: "docs/../secret.txt" },
			{ fs },
		);
		expect(badToolRes.isError).toBe(true);
		expect(badToolRes.output).toContain("ax_invalid_path");
	});

	it("normalizes ax/docs/ aliases to work/docs/ without altering other ax/ paths", async () => {
		const fs = createMemoryWebFs();
		expect(validateAxRelativePath("ax/docs/summary.md")).toBe("work/docs/summary.md");
		expect(validateAxRelativePath("/ax/docs/summary.md")).toBe("work/docs/summary.md");
		expect(validateAxRelativePath("/workspace/ax/docs/summary.md")).toBe("work/docs/summary.md");
		expect(validateAxRelativePath("ax/docs")).toBe("work/docs");
		expect(validateAxRelativePath("ax/schedules.json")).toBe("ax/schedules.json");

		const writeRes = await executeAxTool(
			"skill_ax_doc_write",
			{ path: "ax/docs/weekly.md", content: "# 주간 보고\n내용" },
			{ fs },
		);
		expect(writeRes.isError).toBeUndefined();
		expect(JSON.parse(writeRes.output).path).toBe("work/docs/weekly.md");
		expect(await fs.readText("naia-adk/work/docs/weekly.md")).toBe(
			"# 주간 보고\n내용",
		);
		const readRes = await executeAxTool(
			"skill_ax_doc_read",
			{ path: "ax/docs/weekly.md" },
			{ fs },
		);
		expect(readRes.isError).toBeUndefined();
		expect(readRes.output).toContain("주간 보고");
	});
});

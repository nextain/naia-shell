import type { AnchoredCompactionState } from "@naia-agent/composition/browser-agent.js";
import { describe, expect, it, vi } from "vitest";
import {
	COMPACTION_STATE_DIR,
	COMPACTION_STATE_FILE,
	type OpfsCompactionDirectoryHandleLike,
	type OpfsCompactionFileHandleLike,
	type OpfsCompactionWritableLike,
	makeOpfsCompactionStateStore,
} from "../opfs-compaction-state";

type FakeOpfsFailure =
	| "getRoot"
	| "getDir"
	| "getFile"
	| "readText"
	| "createWritable"
	| "write"
	| "close";

function createFakeOpfsRoot(opts?: {
	initialRaw?: string;
	failAt?: FakeOpfsFailure;
	error?: Error;
	omitCreateWritable?: boolean;
}) {
	const files = new Map<string, string>();
	const dirs = new Set<string>();
	const abortSpy = vi.fn(async () => {});
	if (opts?.initialRaw !== undefined) {
		dirs.add(COMPACTION_STATE_DIR);
		files.set(`${COMPACTION_STATE_DIR}/${COMPACTION_STATE_FILE}`, opts.initialRaw);
	}
	const err =
		opts?.error ?? new DOMException("Quota exceeded", "QuotaExceededError");

	const makeDirHandle = (dirPath: string): OpfsCompactionDirectoryHandleLike => ({
		async getDirectoryHandle(name, options) {
			if (opts?.failAt === "getDir") throw err;
			const nextPath = dirPath ? `${dirPath}/${name}` : name;
			if (!dirs.has(nextPath)) {
				if (options?.create) {
					dirs.add(nextPath);
				} else {
					throw new DOMException(`Missing dir: ${nextPath}`, "NotFoundError");
				}
			}
			return makeDirHandle(nextPath);
		},
		async getFileHandle(name, options) {
			if (opts?.failAt === "getFile") throw err;
			const filePath = dirPath ? `${dirPath}/${name}` : name;
			if (!files.has(filePath)) {
				if (options?.create) {
					files.set(filePath, "");
				} else {
					throw new DOMException(`Missing file: ${filePath}`, "NotFoundError");
				}
			}
			const handle: OpfsCompactionFileHandleLike = {
				async getFile() {
					return {
						async text() {
							if (opts?.failAt === "readText") throw err;
							return files.get(filePath) ?? "";
						},
					};
				},
				...(opts?.omitCreateWritable
					? {}
					: {
							async createWritable(): Promise<OpfsCompactionWritableLike> {
								if (opts?.failAt === "createWritable") throw err;
								let pending = "";
								return {
									async write(data: string) {
										if (opts?.failAt === "write") throw err;
										pending = data;
									},
									async close() {
										if (opts?.failAt === "close") throw err;
										files.set(filePath, pending);
									},
									abort: abortSpy,
								};
							},
						}),
			};
			return handle;
		},
	});

	const getRoot = async () => {
		if (opts?.failAt === "getRoot") throw err;
		return makeDirHandle("");
	};

	return { getRoot, files, dirs, abortSpy };
}

function makeSampleState(
	overrides?: Partial<AnchoredCompactionState>,
): AnchoredCompactionState {
	return {
		version: 1,
		sessionId: "sess-opfs-1",
		sections: {
			goal: "2026 교육 프로그램 기획 확정",
			decisions: ["예산 14,800,000원으로 최종 확정"],
			constraints: ["로컬 실행 필수"],
			filesModified: ["docs/curriculum-v2.md", "work/budget.hwpx"],
			numbersAndDates: ["2026-12-10 14:00", "14,800,000원"],
			openItems: ["강사 섭외 확인 필요"],
			supersededValues: ["12,500,000원", "docs/curriculum-v1.md"],
		},
		lastRecap: "[Anchored handoff — 6 earlier messages compacted; 2 tail messages kept]",
		compactedCount: 6,
		baseCompactedCount: 0,
		headOriginSig: "user\u000012\u0000첫 메시지",
		lastHeadLength: 6,
		lastHeadEndSig: "assistant\u00008\u0000마지막",
		tailSigs: ["user\u00006\u0000최근 1", "assistant\u00006\u0000최근 2"],
		overrideMap: { "12,500,000원": "14,800,000원" },
		updatedAt: 1_764_750_000_000,
		...overrides,
	};
}

describe("makeOpfsCompactionStateStore", () => {
	it("saves and loads AnchoredCompactionState under .naia/compaction-state.json", async () => {
		const { getRoot, files, dirs } = createFakeOpfsRoot();
		const store = makeOpfsCompactionStateStore(getRoot);
		const state = makeSampleState();

		await store.saveState(state);

		expect(dirs.has(COMPACTION_STATE_DIR)).toBe(true);
		expect(
			files.has(`${COMPACTION_STATE_DIR}/${COMPACTION_STATE_FILE}`),
		).toBe(true);

		const loaded = await store.loadState();
		expect(loaded).toEqual(state);
		expect(loaded?.sessionId).toBe("sess-opfs-1");
		expect(loaded?.sections.supersededValues).toEqual([
			"12,500,000원",
			"docs/curriculum-v1.md",
		]);
		expect(loaded?.tailSigs).toEqual([
			"user\u00006\u0000최근 1",
			"assistant\u00006\u0000최근 2",
		]);
	});

	it("returns undefined without throwing when file is missing (NotFoundError)", async () => {
		const { getRoot } = createFakeOpfsRoot();
		const store = makeOpfsCompactionStateStore(getRoot);

		await expect(store.loadState()).resolves.toBeUndefined();
	});

	it("returns undefined without throwing on corrupted JSON", async () => {
		const { getRoot } = createFakeOpfsRoot({ initialRaw: "{not valid json!!!" });
		const store = makeOpfsCompactionStateStore(getRoot);

		await expect(store.loadState()).resolves.toBeUndefined();
	});

	it.each([
		{ name: "wrong version", raw: JSON.stringify({ ...makeSampleState(), version: 2 }) },
		{ name: "non-object root", raw: JSON.stringify(["array"]) },
		{
			name: "missing sections",
			raw: JSON.stringify({ version: 1, lastRecap: "x", compactedCount: 1, updatedAt: 1 }),
		},
		{
			name: "non-string array in supersededValues",
			raw: JSON.stringify({
				...makeSampleState(),
				sections: { ...makeSampleState().sections, supersededValues: [123] },
			}),
		},
		{
			name: "non-string array in tailSigs",
			raw: JSON.stringify({ ...makeSampleState(), tailSigs: [42] }),
		},
		{
			name: "negative compactedCount",
			raw: JSON.stringify({ ...makeSampleState(), compactedCount: -1 }),
		},
	])("returns undefined without throwing on schema mismatch: $name", async ({ raw }) => {
		const { getRoot } = createFakeOpfsRoot({ initialRaw: raw });
		const store = makeOpfsCompactionStateStore(getRoot);

		await expect(store.loadState()).resolves.toBeUndefined();
	});

	it("swallows getRoot, permission, and quota errors in loadState/saveState (best-effort)", async () => {
		const state = makeSampleState();

		for (const failAt of [
			"getRoot",
			"getDir",
			"getFile",
			"createWritable",
			"write",
			"close",
		] as const) {
			const { getRoot, abortSpy } = createFakeOpfsRoot({ failAt });
			const store = makeOpfsCompactionStateStore(getRoot);

			await expect(store.saveState(state)).resolves.toBeUndefined();
			await expect(store.loadState()).resolves.toBeUndefined();
			if (failAt === "write" || failAt === "close") {
				expect(abortSpy).toHaveBeenCalledTimes(1);
			}
		}

		// Sync throw from getRoot is also swallowed.
		const syncThrowStore = makeOpfsCompactionStateStore(() => {
			throw new DOMException("Storage disabled", "SecurityError");
		});
		await expect(syncThrowStore.saveState(state)).resolves.toBeUndefined();
		await expect(syncThrowStore.loadState()).resolves.toBeUndefined();

		// Missing createWritable is a safe no-op.
		const noWritable = createFakeOpfsRoot({ omitCreateWritable: true });
		const noWritableStore = makeOpfsCompactionStateStore(noWritable.getRoot);
		await expect(noWritableStore.saveState(state)).resolves.toBeUndefined();
	});
});

// Real integration with `@naia-agent/composition/browser-agent.js` runs in web mode (NAIA_WEB_AGENT_DIR).
describe.skipIf(import.meta.env.MODE !== "web")(
	"makeOpfsCompactionStateStore + makeAnchoredBrowserCompaction integration",
	() => {
		it("persists state across simulated worker restart and blocks superseded values", async () => {
			const { makeAnchoredBrowserCompaction } = await import(
				"@naia-agent/composition/browser-agent.js"
			);
			const { getRoot, files } = createFakeOpfsRoot();

			// Worker instance 1: initial compaction -> saved to OPFS
			const store1 = makeOpfsCompactionStateStore(getRoot);
			const adapter1 = makeAnchoredBrowserCompaction({
				loadState: store1.loadState,
				saveState: store1.saveState,
			});

			const firstRes = await adapter1.compact({
				sessionId: "sess-restart-1",
				keepTail: 2,
				targetTokens: 1000,
				messages: [
					{
						role: "user",
						content:
							"목표: 교육 운영 계획 확정. 초기 예산은 12,500,000원이며 docs/plan-v1.md를 검토한다.",
					},
					{ role: "assistant", content: "초기 계획을 확인했습니다." },
					{
						role: "user",
						content: "제약: 반드시 오프라인 환경에서도 동작해야 합니다.",
					},
					{ role: "assistant", content: "제약 조건을 반영하겠습니다." },
					{ role: "user", content: "최근 질문 1" },
					{ role: "assistant", content: "최근 답변 1" },
				],
			});

			expect(firstRes.droppedCount).toBe(4);
			expect(firstRes.recap).toContain("12,500,000원");
			expect(
				files.has(`${COMPACTION_STATE_DIR}/${COMPACTION_STATE_FILE}`),
			).toBe(true);

			// Worker instance 2 (simulated restart): loads from OPFS and compacts override turn
			const store2 = makeOpfsCompactionStateStore(getRoot);
			const adapter2 = makeAnchoredBrowserCompaction({
				loadState: store2.loadState,
				saveState: store2.saveState,
			});

			const secondRes = await adapter2.compact({
				sessionId: "sess-restart-1",
				keepTail: 2,
				targetTokens: 1000,
				messages: [
					{ role: "user", content: "최근 질문 1" },
					{ role: "assistant", content: "최근 답변 1" },
					{
						role: "user",
						content:
							"결정 변경: 예산은 12,500,000원에서 14,800,000원으로 최종 확정하고 docs/plan-v1.md 대신 docs/plan-v2.md를 사용합니다.",
					},
					{ role: "assistant", content: "변경 사항을 확정했습니다." },
					{ role: "user", content: "후속 질문 2" },
					{ role: "assistant", content: "후속 답변 2" },
				],
			});

			expect(secondRes.droppedCount).toBe(4);
			// Preserves earlier constraint from Worker 1 via OPFS loadState
			expect(secondRes.recap).toContain("오프라인 환경에서도 동작");
			// Keeps new overridden values
			expect(secondRes.recap).toContain("14,800,000원");
			expect(secondRes.recap).toContain("docs/plan-v2.md");
			// Blocks superseded old values
			expect(secondRes.recap).not.toContain("12,500,000원");
			expect(secondRes.recap).not.toContain("docs/plan-v1.md");

			const persisted = await store2.loadState();
			expect(persisted?.compactedCount).toBe(8);
			expect(persisted?.sections.supersededValues).toContain("12,500,000원");
			expect(persisted?.sections.supersededValues).toContain("docs/plan-v1.md");
		});
	},
);

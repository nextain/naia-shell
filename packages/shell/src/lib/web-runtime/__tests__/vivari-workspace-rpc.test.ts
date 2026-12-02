import { describe, expect, it, vi } from "vitest";
import { withAxWriteLock } from "../../../apps/ax-dashboard/ax-store";
import {
	createVivariWorkspaceDispatcher,
	createVivariWorkspaceHandler,
} from "../vivari-workspace-rpc";
import { createMemoryWebFs } from "../web-fs";

const authorizeWrite = async () => true;

describe("Vivari workspace requests", () => {
	it("writes exact bytes to the shell and reads shell edits without a guest copy", async () => {
		const fs = createMemoryWebFs();
		const handle = createVivariWorkspaceHandler({ fs, authorizeWrite });
		const path = "/workspace/docs/수업/sample.bin";
		const hostPath = "naia-adk/work/docs/수업/sample.bin";
		const original = Uint8Array.of(0, 255, 128, 195, 40);
		await expect(
			handle({ operation: "write", path, base64: "AP+Awyg=" }),
		).resolves.toEqual({ bytes: 5 });
		expect(await fs.readBytes?.(hostPath)).toEqual(original);
		await fs.writeBytes(hostPath, Uint8Array.of(255, 0, 255));
		await expect(handle({ operation: "read", path })).resolves.toEqual({
			base64: "/wD/",
		});
		await expect(
			handle({ operation: "list", path: "/workspace/docs/수업" }),
		).resolves.toEqual({ entries: ["sample.bin"] });
	});

	it("reads and writes text and distinguishes empty from missing files", async () => {
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
		});
		const path = "/workspace/vibe/예시.html";
		await expect(handle({ operation: "read", path })).resolves.toEqual({
			base64: null,
			text: null,
		});
		await expect(
			handle({ operation: "write", path, text: "한글" }),
		).resolves.toEqual({ bytes: 6 });
		await expect(
			handle({ operation: "read", path, encoding: "utf8" }),
		).resolves.toEqual({ text: "한글" });
		await handle({ operation: "write", path, text: "" });
		await expect(handle({ operation: "read", path })).resolves.toEqual({
			base64: "",
			text: "",
		});
	});

	it("rejects out-of-scope and malformed operations without touching files", async () => {
		const fs = createMemoryWebFs();
		const handle = createVivariWorkspaceHandler({ fs, authorizeWrite });
		for (const path of [
			"/ax/schedule.json",
			"/workspace/docs/../vibe/a.md",
			"/workspace/docs//a.md",
			"/workspace/docs/.internal/a.md",
			"/workspace/docs/a\nb",
			"/workspace/docs/a\\b.md",
			"/workspace/docs",
		]) {
			await expect(
				handle({ operation: "write", path, text: "x" }),
			).rejects.toThrow(/vivari_mount_denied/);
		}
		const path = "/workspace/docs/a.md";
		for (const request of [
			null,
			{ operation: "delete", path },
			{ operation: "read", path, encoding: "latin1" },
			{ operation: "write", path, text: "x", base64: "eA==" },
			{ operation: "write", path, base64: "not base64!" },
		]) {
			await expect(handle(request)).rejects.toThrow(
				"vivari_workspace_invalid_request",
			);
		}
		expect(fs.snapshot()).toEqual({});
	});

	it("limits writes by decoded bytes and leaves an existing file intact", async () => {
		const fs = createMemoryWebFs();
		const handle = createVivariWorkspaceHandler({ fs, authorizeWrite });
		const path = "/workspace/docs/a.md";
		const content = "한".repeat(174_763);
		await handle({ operation: "write", path, text: "existing" });
		for (const payload of [
			{ text: content },
			{ base64: Buffer.alloc(512 * 1024 + 1).toString("base64") },
		]) {
			await expect(
				handle({ operation: "write", path, ...payload }),
			).rejects.toThrow("vivari_workspace_file_too_large");
		}
		await expect(fs.readText("naia-adk/work/docs/a.md")).resolves.toBe(
			"existing",
		);
	});

	it("locks before writing and announces a completed OPFS change", async () => {
		const fs = createMemoryWebFs();
		const path = "/workspace/docs/a.md";
		const hostPath = "naia-adk/work/docs/a.md";
		const notify = vi.fn(async () => fs.readText(hostPath));
		const withLock = vi.fn(async <T>(name: string, job: () => Promise<T>) => {
			expect(name).toBe("naia-ax-opfs-write");
			await expect(fs.readText(hostPath)).resolves.toBeNull();
			return job();
		});
		const handle = createVivariWorkspaceHandler({
			fs,
			withLock: <T>(name: string, job: () => Promise<T>) =>
				withLock(name, job) as Promise<T>,
			notify,
			authorizeWrite,
		});
		await handle({ operation: "write", path, text: "saved" });
		expect(withLock).toHaveBeenCalledOnce();
		expect(notify).toHaveBeenCalledExactlyOnceWith({
			scope: "work/docs",
			path: "work/docs/a.md",
		});
		await expect(notify.mock.results[0]?.value).resolves.toBe("saved");
	});

	it("returns both text and base64 when reading text files without encoding (including Korean + spaces)", async () => {
		const fs = createMemoryWebFs();
		const handle = createVivariWorkspaceHandler({ fs, authorizeWrite });
		const path = "/workspace/work/예산안 비교표.md";
		const markdown = "# 양평 예산안 비교표\n\n- 강사비: 300,000원\n";

		await expect(
			handle({ operation: "write", path, text: markdown }),
		).resolves.toEqual({
			bytes: new TextEncoder().encode(markdown).length,
		});

		const result = (await handle({ operation: "read", path })) as {
			base64: string | null;
			text?: string | null;
		};
		expect(result.text).toBe(markdown);
		expect(result.base64).toBe(
			Buffer.from(markdown, "utf8").toString("base64"),
		);

		// Explicit encoding: "base64" returns base64 only even for text files.
		const base64Only = await handle({
			operation: "read",
			path,
			encoding: "base64",
		});
		expect(base64Only).toEqual({
			base64: Buffer.from(markdown, "utf8").toString("base64"),
		});
		expect("text" in base64Only).toBe(false);

		// Case-insensitive extension + nested uncreated subdirectory
		const nestedPath = "/workspace/work/양평 워크숍/SUMMARY.MD";
		await handle({ operation: "write", path: nestedPath, text: "요약" });
		const nestedRead = (await handle({
			operation: "read",
			path: nestedPath,
		})) as { base64: string | null; text?: string | null };
		expect(nestedRead).toEqual({
			base64: Buffer.from("요약", "utf8").toString("base64"),
			text: "요약",
		});
	});

	it("returns only base64 (no text) when reading binary files without encoding", async () => {
		const fs = createMemoryWebFs();
		const handle = createVivariWorkspaceHandler({ fs, authorizeWrite });
		const pngPath = "/workspace/work/sample.png";
		const pngHeader = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
		const b64 = Buffer.from(pngHeader).toString("base64");

		await handle({ operation: "write", path: pngPath, base64: b64 });
		const result = await handle({ operation: "read", path: pngPath });
		expect(result).toEqual({ base64: b64 });
		expect("text" in result).toBe(false);
	});

	it("accepts content alias on write through approval gate and rejects ambiguous payloads", async () => {
		const fs = createMemoryWebFs();
		const approveSpy = vi.fn(async () => true);
		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: approveSpy,
		});
		const path = "/workspace/work/예산안 비교표.md";
		const body = "# 예산안\n| 항목 | 금액 |\n| --- | ---: |\n| 재료비 | 150,000 |\n";

		await expect(
			handle({ operation: "write", path, content: body }),
		).resolves.toEqual({
			bytes: new TextEncoder().encode(body).length,
		});
		expect(approveSpy).toHaveBeenCalledExactlyOnceWith(
			{ scope: "work/예산안 비교표.md", path: "work/예산안 비교표.md" },
			{ content: body },
		);
		await expect(fs.readText("naia-adk/work/예산안 비교표.md")).resolves.toBe(
			body,
		);

		// Ambiguous or oversized content payloads must be rejected without corrupting existing file.
		for (const badRequest of [
			{ operation: "write", path, text: "a", content: "b" },
			{ operation: "write", path, content: "a", base64: "YQ==" },
			{ operation: "write", path, content: 123 },
		]) {
			await expect(handle(badRequest)).rejects.toThrow(
				"vivari_workspace_invalid_request",
			);
		}
		await expect(
			handle({ operation: "write", path, content: "한".repeat(174_763) }),
		).rejects.toThrow("vivari_workspace_file_too_large");
		await expect(fs.readText("naia-adk/work/예산안 비교표.md")).resolves.toBe(
			body,
		);
	});
});

describe("Vivari workspace stdout dispatch", () => {
	it("correlates workspace replies without consuming Codex results or events", async () => {
		const fs = createMemoryWebFs();
		const authorizeWrite = vi.fn(async () => true);
		const dispatch = createVivariWorkspaceDispatcher({ fs, authorizeWrite });
		const path = "/workspace/docs/a.md";
		const request = { operation: "write", path, text: "saved" };
		await expect(
			dispatch({ method: "turn/completed" }),
		).resolves.toBeUndefined();
		await expect(
			dispatch({
				id: 1,
				method: "guest/workspace",
				params: { id: "workspace-1", request },
			}),
		).resolves.toBeUndefined();
		await expect(
			dispatch({
				method: "guest/workspace",
				params: { id: "workspace-1", request },
			}),
		).resolves.toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", result: { bytes: 5 } },
		});
		expect(authorizeWrite).toHaveBeenCalledExactlyOnceWith(
			{ scope: "work/docs", path: "work/docs/a.md" },
			{ content: "saved" },
		);
		expect(await fs.readText("naia-adk/work/docs/a.md")).toBe("saved");
	});

	it("keeps the file unchanged when the host does not approve a write", async () => {
		const fs = createMemoryWebFs();
		const path = "/workspace/docs/a.md";
		const dispatch = createVivariWorkspaceDispatcher({ fs });
		await expect(
			dispatch({
				method: "guest/workspace",
				params: {
					id: "workspace-1",
					request: { operation: "write", path, text: "x" },
				},
			}),
		).resolves.toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "vivari_workspace_write_denied" },
		});
		expect(fs.snapshot()).toEqual({});
	});

	it("drops an approved write if its guest closes while it waits for the shared lock", async () => {
		const fs = createMemoryWebFs();
		const controller = new AbortController();
		const dispatch = createVivariWorkspaceDispatcher({
			fs,
			signal: controller.signal,
			authorizeWrite: async () => true,
			withLock: async (_name, job) => {
				controller.abort();
				return job();
			},
		});
		await expect(
			dispatch({
				method: "guest/workspace",
				params: {
					id: "workspace-1",
					request: {
						operation: "write",
						path: "/workspace/docs/a.md",
						text: "x",
					},
				},
			}),
		).resolves.toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "vivari_workspace_write_denied" },
		});
		expect(fs.snapshot()).toEqual({});
	});
});

describe("Non-reentrant Web Locks deadlock regression (naia-ax-opfs-write)", () => {
	function installNonReentrantNavigatorLocks(): () => void {
		const held = new Set<string>();
		const fakeLocks = {
			async request<T>(name: string, cb: () => Promise<T>): Promise<T> {
				if (held.has(name)) {
					throw new Error(`REENTRANT_LOCK_DEADLOCK:${name}`);
				}
				held.add(name);
				try {
					return await cb();
				} finally {
					held.delete(name);
				}
			},
		};
		const prevNavigator = globalThis.navigator;
		Object.defineProperty(globalThis, "navigator", {
			configurable: true,
			writable: true,
			value: {
				...(prevNavigator ?? {}),
				locks: fakeLocks,
			},
		});
		return () => {
			Object.defineProperty(globalThis, "navigator", {
				configurable: true,
				writable: true,
				value: prevNavigator,
			});
		};
	}

	it("completes all AX write tools and tier-2 app tools without re-entering naia-ax-opfs-write", async () => {
		const restoreLocks = installNonReentrantNavigatorLocks();
		try {
			const fs = createMemoryWebFs();
			await fs.writeBytes(
				"naia-adk/work/docs/plan-draft.md",
				"# 활동 계획서\n\n- 동아리명: 책으로 잇는 미래\n",
			);

			const registry = {
				get: () => undefined,
				list: () => [
					{
						id: "demo-app",
						name: "Demo App",
						source: "builtin" as const,
						tools: [
							{
								name: "demo_app_save",
								description: "Save via ax write lock",
								tier: 2 as const,
								parameters: { type: "object" as const, properties: {} },
							},
						],
					},
				],
			};

			const handle = createVivariWorkspaceHandler({
				fs,
				authorizeWrite,
				registry: registry as never,
				dispatchAppTool: async () => {
					await withAxWriteLock(async () => {
						await fs.writeBytes("naia-adk/work/docs/app-out.txt", "ok");
					});
					return "saved";
				},
			});

			const docWrite = (await handle({
				operation: "ax_tool",
				tool: "skill_ax_doc_write",
				args: {
					path: "projects/gongmo-rules-note.md",
					content: "# 공고 핵심 기준\n- 강사비 30% 이내\n",
				},
			})) as { output: string; isError: boolean };
			expect(docWrite.isError).toBe(false);
			expect(
				await fs.readText("naia-adk/projects/gongmo-rules-note.md"),
			).toContain("강사비 30% 이내");

			const xlsxWrite = (await handle({
				operation: "ax_tool",
				tool: "skill_ax_xlsx_write",
				args: {
					outputPath: "work/docs/최종_예산안.xlsx",
					sheets: [
						{
							name: "예산",
							rows: [
								["비목", "금액"],
								["도서구입비", 240000],
							],
						},
					],
				},
			})) as { output: string; isError: boolean };
			expect(xlsxWrite.isError).toBe(false);
			expect(
				(await fs.readBytes?.("naia-adk/work/docs/최종_예산안.xlsx"))?.length,
			).toBeGreaterThan(0);

			const hwpxFill = (await handle({
				operation: "ax_tool",
				tool: "skill_ax_hwpx_fill",
				args: {
					markdownPath: "work/docs/plan-draft.md",
					outputPath: "work/docs/최종_활동계획서.hwpx",
				},
			})) as { output: string; isError: boolean };
			expect(hwpxFill.isError).toBe(false);
			expect(
				(await fs.readBytes?.("naia-adk/work/docs/최종_활동계획서.hwpx"))
					?.length,
			).toBeGreaterThan(0);

			const schedUpsert = (await handle({
				operation: "ax_tool",
				tool: "skill_ax_schedule_upsert",
				args: {
					title: "공모 제출 최종 점검 알림",
					start: "2026-12-03T10:00",
					kind: "schedule",
				},
			})) as { output: string; isError: boolean };
			expect(schedUpsert.isError).toBe(false);
			expect(await fs.readText("naia-adk/.ax/schedule.json")).toContain(
				"공모 제출 최종 점검 알림",
			);

			const noteAdd = (await handle({
				operation: "ax_tool",
				tool: "skill_ax_doc_note_add",
				args: {
					path: "projects/gongmo-rules-note.md",
					text: "양평 공모전 핵심 기준 확인 완료",
				},
			})) as { output: string; isError: boolean };
			expect(noteAdd.isError).toBe(false);

			const appSave = (await handle({
				operation: "app_tool",
				tool: "demo_app_save",
				args: {},
			})) as { output: string; isError: boolean };
			expect(appSave).toEqual({ output: "saved", isError: false });
			expect(await fs.readText("naia-adk/work/docs/app-out.txt")).toBe("ok");
		} finally {
			restoreLocks();
		}
	});

	it("serializes tier-2 app tools and appstore writes with dedicated naia-app-write lock without colliding with naia-ax-opfs-write", async () => {
		const held = new Set<string>();
		const acquiredLocks: string[] = [];
		const activeEvents: string[] = [];
		const fakeLocks = {
			async request<T>(name: string, cb: () => Promise<T>): Promise<T> {
				if (held.has(name)) {
					throw new Error(`REENTRANT_LOCK_DEADLOCK:${name}`);
				}
				held.add(name);
				acquiredLocks.push(name);
				try {
					return await cb();
				} finally {
					held.delete(name);
				}
			},
		};
		const prevNavigator = globalThis.navigator;
		Object.defineProperty(globalThis, "navigator", {
			configurable: true,
			writable: true,
			value: {
				...(prevNavigator ?? {}),
				locks: fakeLocks,
			},
		});

		try {
			const fs = createMemoryWebFs();
			const registry = {
				get: () => undefined,
				list: () => [
					{
						id: "demo-app",
						name: "Demo App",
						source: "builtin" as const,
						tools: [
							{
								name: "demo_app_save",
								description: "Save via ax write lock",
								tier: 2 as const,
								parameters: { type: "object" as const, properties: {} },
							},
						],
					},
				],
			};

			const handle = createVivariWorkspaceHandler({
				fs,
				authorizeWrite,
				registry: registry as never,
				dispatchAppTool: async () => {
					activeEvents.push("app:start");
					await withAxWriteLock(async () => {
						activeEvents.push("ax:inside-app");
						await fs.writeBytes("naia-adk/work/docs/app-nested.txt", "nested");
					});
					activeEvents.push("app:end");
					return "saved-nested";
				},
				appStoreDeps: {
					adapter: {} as never,
					registry: {
						get: (id: string) =>
							id === "com.nextain.tarot"
								? ({
										id: "com.nextain.tarot",
										name: "Tarot",
										source: "installed",
										center: () => null,
									} as never)
								: undefined,
						list: () => [],
					},
					getActiveApp: () => null,
					setActiveApp: () => {},
					removeInstalled: async () => {
						await withAxWriteLock(async () => {
							await fs.writeBytes(
								"naia-adk/work/docs/appstore-nested.txt",
								"removed",
							);
						});
					},
				},
			});

			const appRes = (await handle({
				operation: "app_tool",
				tool: "demo_app_save",
				args: {},
			})) as { output: string; isError: boolean };
			expect(appRes).toEqual({ output: "saved-nested", isError: false });
			expect(activeEvents).toEqual(["app:start", "ax:inside-app", "app:end"]);
			expect(acquiredLocks).toEqual([
				"naia-app-write",
				"naia-ax-opfs-write",
			]);

			acquiredLocks.length = 0;
			const storeRes = (await handle({
				operation: "appstore_tool",
				tool: "skill_appstore_uninstall",
				args: { appId: "com.nextain.tarot" },
			})) as { output: string; isError: boolean };
			expect(storeRes.isError).toBe(false);
			expect(acquiredLocks).toEqual([
				"naia-app-write",
				"naia-ax-opfs-write",
			]);
		} finally {
			Object.defineProperty(globalThis, "navigator", {
				configurable: true,
				writable: true,
				value: prevNavigator,
			});
		}
	});
});

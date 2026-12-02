// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AxReminderHost } from "../../../apps/ax-dashboard/AxReminderHost";
import { startAxReminderWatcher } from "../../../apps/ax-dashboard/ax-reminder-runner";
import { upsertScheduleItem } from "../../../apps/ax-dashboard/ax-store";
import { SlidesCenterArea } from "../../../apps/slides/SlidesCenterArea";
import { WorkspaceOfficePreview } from "../../../apps/workspace/WebOfficePreview";
import { WebVivariTerminalPanel } from "../../../apps/workspace/WebVivariTerminalPanel";
import { useAppStore } from "../../../stores/app";
import { appRegistry } from "../../app-registry";
import { clearCachedLabCredits } from "../../lab-balance";
import {
	type CodexAppServerLike,
	createVivariCodexEngine,
	formatVivariToolStartLog,
} from "../vivari-codex-engine";
import { createVivariGuestAppServer } from "../vivari-guest-app-server";
import {
	getVivariSessionSnapshot,
	resetVivariSessionMonitorForTests,
} from "../vivari-session-monitor";
import { redeemWebCoupon } from "../web-coupon";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";
import { WEB_ADK_EDIT_MAX_BYTES } from "../web-adk-policy";
import { routeCommand } from "../router";
import * as webWorkspaceFiles from "../web-workspace-files";
import * as slidesPptxBrowser from "../../slides-pptx-browser";
import * as vivariWorkspaceRpc from "../vivari-workspace-rpc";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));
let mockWebMode = true;
vi.mock("../web-assets", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../web-assets")>();
	return {
		...actual,
		isWebMode: () => mockWebMode,
	};
});

function makeCodexServer() {
	const requests: { method: string; params?: Record<string, unknown> }[] = [];
	let handler:
		| ((event: { method: string; params: Record<string, unknown> }) => void)
		| null = null;
	const server: CodexAppServerLike = {
		async request(req) {
			requests.push(req);
			if (req.method === "thread/start") return { thread: { id: "th-w420a" } };
			if (req.method === "turn/start") return { turn: { id: "tu-w420a-1" } };
			return {};
		},
		setEventHandler(fn) {
			handler = fn;
		},
		setSessionOptions() {},
		set_code_executor() {},
		free() {},
	};
	return {
		server,
		requests,
		emit: (method: string, params: Record<string, unknown>) =>
			handler?.({ method, params }),
	};
}

async function flush(ticks = 8): Promise<void> {
	for (let i = 0; i < ticks; i++) await Promise.resolve();
}

function formatExpectedLocalYmdHm(iso: string): string {
	const d = new Date(iso);
	const yyyy = d.getFullYear();
	const mm = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	const hh = String(d.getHours()).padStart(2, "0");
	const mi = String(d.getMinutes()).padStart(2, "0");
	return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

describe("Wave 4.20a: Codex live trace, PPTX open-in-slides, reminder local time/permission, coupon 410/422, web explorer markdown write", () => {
	const origNotification = globalThis.Notification;

	beforeEach(() => {
		localStorage.clear();
		clearCachedLabCredits();
		resetVivariSessionMonitorForTests();
		useAppStore.setState({ activeApp: null });
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		delete (window as unknown as Record<string, unknown>).__NAIA_PENDING_SLIDES_PPTX__;
		if (typeof globalThis.ResizeObserver === "undefined") {
			globalThis.ResizeObserver = class ResizeObserver {
				observe() {}
				unobserve() {}
				disconnect() {}
			};
		}
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		setWebFsForTests(null);
		appRegistry.unregister("land.naia.slides");
		appRegistry.unregister("slides");
		resetVivariSessionMonitorForTests();
		useAppStore.setState({ activeApp: null });
		delete (window as unknown as Record<string, unknown>).__NAIA_PENDING_SLIDES_PPTX__;
		if (origNotification === undefined) {
			delete (globalThis as unknown as Record<string, unknown>).Notification;
		} else {
			Object.defineProperty(globalThis, "Notification", {
				value: origNotification,
				configurable: true,
				writable: true,
			});
		}
	});

	describe("1. naia-agent real-time Codex trace streaming", () => {
		it("extracts detail (path, write bytes, title/query) on guest/toolStart and emits guest/toolEnd(success:false) on dispatchWorkspace rejection", async () => {
			let resolveRead: ((v: { done: boolean; value?: string }) => void) | null = null;
			const queue: Array<{ done: boolean; value?: string }> = [];
			const pushLine = (obj: unknown) => {
				const chunk = { done: false, value: `${JSON.stringify(obj)}\n` };
				if (resolveRead) {
					const fn = resolveRead;
					resolveRead = null;
					fn(chunk);
				} else {
					queue.push(chunk);
				}
			};
			let exitResolve: (code: number) => void = () => {};
			const exitPromise = new Promise<number>((r) => {
				exitResolve = r;
			});

			const dispatchSpy = vi.fn();
			let callCount = 0;
			vi.spyOn(vivariWorkspaceRpc, "createVivariWorkspaceDispatcher").mockReturnValue(
				(async (frame: unknown) => {
					dispatchSpy(frame);
					callCount += 1;
					if (callCount === 1) {
						return {
							method: "guest/workspaceResult",
							params: { id: "ws-write-1", result: { ok: true } },
						};
					}
					throw new Error("simulated_workspace_crash");
				}) as unknown as ReturnType<typeof vivariWorkspaceRpc.createVivariWorkspaceDispatcher>,
			);

			const guestServer = createVivariGuestAppServer({
				token: "tok-test",
				assets: {
					guest: new TextEncoder().encode("/* guest */"),
					harnessJs: new TextEncoder().encode("/* harness */"),
					harnessWasm: new Uint8Array([0, 97, 115, 109]),
					manifest: { version: "1", files: {} },
					vivariIndexUrl: "https://example.invalid/vivari/index.js",
				} as unknown as Parameters<typeof createVivariGuestAppServer>[0]["assets"],
				isolated: () => true,
				gateway: "https://example.invalid",
				getVm: async () => ({
					fs: { writeFile: async () => {} },
					spawn: async () => ({
						stdout: {
							getReader: () => ({
								read: () =>
									queue.length > 0
										? Promise.resolve(queue.shift()!)
										: new Promise((r) => {
												resolveRead = r;
											}),
							}),
						},
						input: {
							getWriter: () => ({
								write: (raw: string) => {
									const parsed = JSON.parse(raw.trim());
									if (parsed.method === "guest/initialize") {
										pushLine({ id: parsed.id, result: { ok: true } });
									}
								},
							}),
						},
						exit: exitPromise,
					}),
				}),
			});

			const events: Array<{ method: string; params: Record<string, unknown> }> = [];
			guestServer.setEventHandler((ev) => events.push(ev));

			const bootReq = guestServer.request({ method: "thread/start" });
			await flush();
			pushLine({ method: "guest/ready", params: { pid: 42 } });
			await flush();
			pushLine({ id: 2, result: { thread: { id: "th-guest" } } });
			await bootReq;

			// 1) Write workspace request with nested arguments (filePath + content bytes)
			const bigContent = "a".repeat(4301); // ~4.2KB
			pushLine({
				method: "guest/workspace",
				params: {
					id: "ws-write-1",
					request: {
						operation: "write",
						arguments: {
							filePath: "work/vibe/checklist.html",
							content: bigContent,
						},
					},
				},
			});
			await flush(12);

			const start1 = events.find(
				(e) => e.method === "guest/toolStart" && e.params.toolCallId === "ws-write-1",
			);
			expect(start1).toBeDefined();
			expect(String(start1?.params.detail ?? "")).toContain("work/vibe/checklist.html");
			expect(String(start1?.params.detail ?? "")).toContain("4.2KB");

			// 2) Second workspace request whose dispatchWorkspace rejects -> must still emit guest/toolEnd(success:false)
			pushLine({
				method: "guest/workspace",
				params: {
					id: "ws-fail-2",
					request: {
						tool: "search_docs",
						params: {
							query: "가정통신문 양식 검색",
						},
					},
				},
			});
			await flush(12);

			const start2 = events.find(
				(e) => e.method === "guest/toolStart" && e.params.toolCallId === "ws-fail-2",
			);
			expect(String(start2?.params.detail ?? "")).toContain("가정통신문 양식 검색");

			const end2 = events.find(
				(e) => e.method === "guest/toolEnd" && e.params.toolCallId === "ws-fail-2",
			);
			expect(end2).toBeDefined();
			expect(end2?.params.success).toBe(false);

			exitResolve(0);
			guestServer.free();
		});

		it("records reasoning deltas, commandExecution, fileChange, mcpToolCall, and Korean tool verbs and displays them in WebVivariTerminalPanel", async () => {
			let currentMs = new Date(2026, 11, 1, 11, 20, 5).getTime();
			const { server, emit } = makeCodexServer();
			const engine = createVivariCodexEngine({
				origin: "test-double",
				createAppServer: () => server,
				getSession: () => ({ token: "tok-w420a" }),
				emit: () => {},
				now: () => currentMs,
				fs: createMemoryWebFs(),
			});

			try {
				engine.sendLine(
					JSON.stringify({
						type: "chat_request",
						requestId: "req-w420a-1",
						messages: [{ role: "user", content: "가정통신문 정리해줘" }],
					}),
				);
				await flush();

				// Reasoning deltas flushed on newline
				emit("item/reasoning/summaryTextDelta", {
					threadId: "th-w420a",
					delta: "먼저 가정통신문 문서를 확인해야 합니다.\n",
				});
				// Reasoning delta buffered until item/completed
				emit("item/reasoning/textDelta", {
					threadId: "th-w420a",
					delta: "체크리스트 HTML을 생성합니다.",
				});
				emit("item/completed", {
					threadId: "th-w420a",
					item: { id: "rs-1", type: "reasoning" },
				});

				// commandExecution
				emit("item/started", {
					threadId: "th-w420a",
					item: { id: "cmd-1", type: "commandExecution", command: "ls -la /workspace/docs" },
				});

				// fileChange
				emit("item/completed", {
					threadId: "th-w420a",
					item: {
						id: "fc-1",
						type: "fileChange",
						changes: [{ path: "work/vibe/checklist.html" }],
					},
				});

				// mcpToolCall
				emit("item/started", {
					threadId: "th-w420a",
					item: {
						id: "mcp-1",
						type: "mcpToolCall",
						tool: "read_doc",
						arguments: { path: "work/docs/03_가정통신문.md" },
					},
				});

				// guest/toolStart with read/write Korean verbs
				emit("guest/toolStart", {
					threadId: "th-w420a",
					toolCallId: "ws-r1",
					toolName: "read",
					detail: "work/docs/03_가정통신문.md",
				});
				currentMs += 3000;
				emit("guest/toolStart", {
					threadId: "th-w420a",
					toolCallId: "ws-w1",
					toolName: "write",
					detail: "work/vibe/checklist.html (4.2KB)",
				});

				const snap = getVivariSessionSnapshot();
				expect(
					snap.events.some(
						(e) => e.kind === "reasoning" && e.summary.includes("💭") && e.summary.includes("가정통신문 문서를 확인"),
					),
				).toBe(true);
				expect(
					snap.events.some(
						(e) => e.kind === "reasoning" && e.summary.includes("체크리스트 HTML을 생성"),
					),
				).toBe(true);
				expect(
					snap.events.some(
						(e) => e.kind === "command" && e.summary.includes("$ ls -la /workspace/docs"),
					),
				).toBe(true);
				expect(
					snap.events.some(
						(e) => e.kind === "file_change" && e.summary.includes("✏️ 파일 변경") && e.summary.includes("work/vibe/checklist.html"),
					),
				).toBe(true);
				expect(
					snap.events.some(
						(e) => e.kind === "tool_call" && e.summary.includes("▶ 읽기: work/docs/03_가정통신문.md"),
					),
				).toBe(true);
				expect(
					snap.events.some(
						(e) => e.kind === "tool_call" && e.summary.includes("▶ 쓰기: work/vibe/checklist.html (4.2KB)"),
					),
				).toBe(true);

				// Verify formatVivariToolStartLog directly too
				expect(
					formatVivariToolStartLog("read", currentMs, "work/docs/03_가정통신문.md"),
				).toContain("▶ 읽기: work/docs/03_가정통신문.md");
				expect(
					formatVivariToolStartLog("write", currentMs, "work/vibe/checklist.html (4.2KB)"),
				).toContain("▶ 쓰기: work/vibe/checklist.html (4.2KB)");

				render(<WebVivariTerminalPanel defaultExpanded />);
				fireEvent.click(screen.getByTestId("web-vivari-agent-tab"));
				const eventsEl = screen.getByTestId("web-vivari-agent-events");
				expect(eventsEl.querySelector('[data-event-kind="reasoning"]')).not.toBeNull();
				expect(eventsEl.querySelector('[data-event-kind="command"]')).not.toBeNull();
				expect(eventsEl.querySelector('[data-event-kind="file_change"]')).not.toBeNull();
				expect(eventsEl.querySelector('[data-event-kind="tool_call"]')).not.toBeNull();
			} finally {
				engine.dispose();
			}
		});
	});

	describe("2. Explorer .pptx preview [슬라이드 앱으로 열기] button & SlidesCenterArea hook", () => {
		it("shows [슬라이드 앱으로 열기] on .pptx, opens installed slides app with pending payload + event, and shows missing notice when uninstalled", async () => {
			const pptxBytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3]);
			vi.spyOn(webWorkspaceFiles, "getWebWorkspaceFile").mockResolvedValue(
				new File([pptxBytes], "deck.pptx", {
					type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
				}),
			);

			// Non-web uninstalled case first: keeps missing notice safely on desktop
			mockWebMode = false;
			const { rerender } = render(
				<WorkspaceOfficePreview path="opfs://naia-adk/work/docs/deck.pptx" />,
			);
			const btn = await screen.findByTestId("web-office-open-in-slides");
			fireEvent.click(btn);
			const missing = await screen.findByTestId("web-office-slides-missing");
			expect(missing.textContent).toContain("슬라이드 앱을 앱스토어에서 먼저 설치해 주세요.");

			// Web mode with empty registry auto-registers built-in Slides app and opens PPTX
			mockWebMode = true;
			const receivedEvents: Array<{ path: string; bytes: Uint8Array }> = [];
			const onOpen = (ev: Event) => {
				receivedEvents.push((ev as CustomEvent<{ path: string; bytes: Uint8Array }>).detail);
			};
			window.addEventListener("naia:slides-open-pptx", onOpen);
			try {
				rerender(<WorkspaceOfficePreview path="opfs://naia-adk/work/docs/deck.pptx" />);
				fireEvent.click(screen.getByTestId("web-office-open-in-slides"));
				await waitFor(() => {
					expect(useAppStore.getState().activeApp).toBe("land.naia.slides");
				});
				expect(appRegistry.get("land.naia.slides")).toBeDefined();
				const pending = (
					window as unknown as {
						__NAIA_PENDING_SLIDES_PPTX__?: { path: string; bytes: Uint8Array };
					}
				).__NAIA_PENDING_SLIDES_PPTX__;
				expect(pending?.path).toBe("opfs://naia-adk/work/docs/deck.pptx");
				expect(Array.from(pending?.bytes ?? [])).toEqual(Array.from(pptxBytes));
				expect(receivedEvents).toHaveLength(1);
				expect(receivedEvents[0]?.path).toBe("opfs://naia-adk/work/docs/deck.pptx");

				// Explicit installed non-iframe slides app case
				appRegistry.register({
					id: "land.naia.slides",
					name: "Slides",
					source: "installed",
					storeSignatureVerified: true,
					center: () => null,
				});
				useAppStore.getState().setActiveApp("workspace");
				rerender(<WorkspaceOfficePreview path="opfs://naia-adk/work/docs/deck.pptx" />);
				fireEvent.click(screen.getByTestId("web-office-open-in-slides"));
				await waitFor(() => {
					expect(useAppStore.getState().activeApp).toBe("land.naia.slides");
				});
				expect(receivedEvents).toHaveLength(2);
			} finally {
				mockWebMode = true;
				window.removeEventListener("naia:slides-open-pptx", onOpen);
			}
		});

		it("SlidesCenterArea auto-imports pending __NAIA_PENDING_SLIDES_PPTX__ on mount", async () => {
			const pptxBytes = new Uint8Array([80, 75, 3, 4, 9, 8]);
			(
				window as unknown as {
					__NAIA_PENDING_SLIDES_PPTX__?: { path: string; bytes: Uint8Array };
				}
			).__NAIA_PENDING_SLIDES_PPTX__ = {
				path: "opfs://naia-adk/work/docs/intro.pptx",
				bytes: pptxBytes,
			};

			const importSpy = vi
				.spyOn(slidesPptxBrowser, "importPptxInBrowser")
				.mockResolvedValue({
					file: new File([new Uint8Array([37, 80, 68, 70])], "intro.pdf", {
						type: "application/pdf",
					}),
					script: null,
					scriptReadFailed: false,
					videos: [],
					videoReadFailures: [],
					pageTexts: ["Slide 1"],
				});

			const mockNaia = {
				pushContext: vi.fn(),
				onToolCall: vi.fn(() => () => {}),
				registerTabSkill: vi.fn(() => () => {}),
			};

			render(
				<SlidesCenterArea
					naia={mockNaia as unknown as Parameters<typeof SlidesCenterArea>[0]["naia"]}
				/>,
			);

			await waitFor(() => {
				expect(importSpy).toHaveBeenCalledTimes(1);
			});
			const passedFile = importSpy.mock.calls[0]?.[0];
			expect(passedFile?.name).toBe("intro.pptx");
			expect(
				(window as unknown as Record<string, unknown>).__NAIA_PENDING_SLIDES_PPTX__,
			).toBeUndefined();
		});
	});

	describe("3. Schedule reminder local time & browser notification permission button", () => {
		it("formats reminder banner and Notification body in local YYYY-MM-DD HH:MM and exposes browser notification permission button when default", async () => {
			const memFs = createMemoryWebFs();
			setWebFsForTests(memFs);

			const targetDate = new Date(2026, 11, 1, 14, 30, 0);
			const targetLocalStart = "2026-12-01T14:30";
			const expectedLocal = formatExpectedLocalYmdHm(targetLocalStart);

			await upsertScheduleItem(
				{
					id: "sched-w420a-1",
					title: "교직원 회의",
					start: targetLocalStart,
					reminderMinutesBefore: 10,
				},
				memFs,
			);

			// Test Notification body formatting when granted
			const notifCalls: Array<{ title: string; body?: string }> = [];
			class MockNotificationGranted {
				static permission: NotificationPermission = "granted";
				static requestPermission = vi.fn(async () => "granted" as NotificationPermission);
				constructor(title: string, opts?: NotificationOptions) {
					notifCalls.push({ title, body: opts?.body });
				}
			}
			Object.defineProperty(globalThis, "Notification", {
				value: MockNotificationGranted,
				configurable: true,
				writable: true,
			});

			const watcher = startAxReminderWatcher({
				fs: memFs,
				now: () => new Date(targetDate.getTime() - 5 * 60_000),
				intervalMs: 60_000,
			});
			await flush(16);
			watcher.stop();

			expect(notifCalls.length).toBeGreaterThanOrEqual(1);
			expect(notifCalls[0]?.body).toContain(expectedLocal);
			expect(notifCalls[0]?.body).not.toContain("T");

			// Now test AxReminderHost banner with Notification.permission === "default"
			const requestPermSpy = vi.fn(async () => "granted" as NotificationPermission);
			class MockNotificationDefault {
				static permission: NotificationPermission = "default";
				static requestPermission = requestPermSpy;
				constructor() {}
			}
			Object.defineProperty(globalThis, "Notification", {
				value: MockNotificationDefault,
				configurable: true,
				writable: true,
			});

			vi.useFakeTimers();
			vi.setSystemTime(new Date(targetDate.getTime() - 5 * 60_000));
			try {
				render(<AxReminderHost />);
				await act(async () => {
					await Promise.resolve();
					await Promise.resolve();
					await Promise.resolve();
					await Promise.resolve();
				});
				const banner = screen.getByTestId("ax-reminder-banner");
				expect(banner.textContent).toContain("교직원 회의");
				expect(banner.textContent).toContain(expectedLocal);
				expect(banner.textContent).not.toContain(targetLocalStart);

				const permBtn = screen.getByTestId("ax-reminder-enable-browser-notif");
				expect(permBtn.textContent).toContain("브라우저 알림 허용");
				await act(async () => {
					fireEvent.click(permBtn);
					await Promise.resolve();
				});
				expect(requestPermSpy).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe("4. Coupon BFF string amount parsing & 410/422 mapping", () => {
		it("parses string numeric granted_credits and maps 410/422 to invalid_or_expired", async () => {
			const okFetch = vi.fn(async () =>
				new Response(JSON.stringify({ amount: "30000" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			) as unknown as typeof fetch;

			const resOk = await redeemWebCoupon("YP2026-AB12", { fetchImpl: okFetch });
			expect(resOk).toMatchObject({ ok: true, grantedCredits: 30000 });

			for (const status of [410, 422]) {
				const errFetch = vi.fn(async () =>
					new Response(JSON.stringify({ detail: "expired" }), {
						status,
						headers: { "Content-Type": "application/json" },
					}),
				) as unknown as typeof fetch;
				const resErr = await redeemWebCoupon("YP2026-AB12", { fetchImpl: errFetch });
				expect(resErr).toMatchObject({
					ok: false,
					status,
					code: "invalid_or_expired",
				});
			}
		});
	});

	describe("5. Normal web mode explorer markdown/text save via workspace_write_file", () => {
		it("writes work/docs/sample.md and AGENTS.md in normal web mode, blocks traversal, and preserves kiosk allowlist", async () => {
			const memFs = createMemoryWebFs();
			setWebFsForTests(memFs);

			// Normal web mode (VITE_NAIA_KIOSK_DEMO=0)
			await routeCommand("workspace_write_file", {
				path: "opfs://naia-adk/work/docs/sample.md",
				content: "# 수정된 문서\n본문입니다.",
			});
			expect(await memFs.readText("naia-adk/work/docs/sample.md")).toBe(
				"# 수정된 문서\n본문입니다.",
			);

			await routeCommand("workspace_write_file", {
				path: "opfs://naia-adk/AGENTS.md",
				content: "# Updated AGENTS",
			});
			expect(await memFs.readText("naia-adk/AGENTS.md")).toBe("# Updated AGENTS");

			// Traversal blocked
			await expect(
				routeCommand("workspace_write_file", {
					path: "opfs://naia-adk/../outside.md",
					content: "nope",
				}),
			).rejects.toThrow("web_workspace_write_not_allowed");

			// Oversize blocked
			await expect(
				routeCommand("workspace_write_file", {
					path: "opfs://naia-adk/work/docs/huge.md",
					content: "x".repeat(WEB_ADK_EDIT_MAX_BYTES + 1),
				}),
			).rejects.toThrow("web_workspace_file_too_large");

			// Kiosk mode still enforces allowlist
			vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
			await expect(
				routeCommand("workspace_write_file", {
					path: "opfs://naia-adk/naia-settings/config.json",
					content: "{}",
				}),
			).rejects.toThrow("web_workspace_write_not_allowed");
		});
	});
});

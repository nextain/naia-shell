// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	NoopContextBridge,
	type AppContext,
	type ToolHandler,
} from "../../../lib/app-registry";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import AxDashboardApp from "../AxDashboardApp";
import {
	AX_VIBE_DIR,
	formatLocalDateTime,
	readAxDoc,
	upsertScheduleItem,
	writeAxDoc,
} from "../ax-store";

class SpyBridge extends NoopContextBridge {
	contexts: AppContext[] = [];
	handlers = new Map<string, ToolHandler>();

	override pushContext(ctx: AppContext): void {
		this.contexts.push(ctx);
	}

	override onToolCall(toolName: string, handler: ToolHandler): () => void {
		this.handlers.set(toolName, handler);
		return () => {
			this.handlers.delete(toolName);
		};
	}
}

describe("AxDashboardApp UI", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;
	let bridge: SpyBridge;

	beforeEach(() => {
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
		bridge = new SpyBridge();
	});

	afterEach(() => {
		cleanup();
		setWebFsForTests(null);
		vi.restoreAllMocks();
	});

	it("switches across 3 tabs, shows due reminder banner, and converts doc to sandboxed web preview", async () => {
		const now = new Date();
		await upsertScheduleItem(
			{
				title: "지금 알림 테스트 일정",
				kind: "schedule",
				start: formatLocalDateTime(now),
				reminderMinutesBefore: 5,
			},
			fs,
		);

		render(<AxDashboardApp naia={bridge} />);

		// Reminder banner appears for due schedule
		await waitFor(() => {
			expect(screen.getByTestId("ax-reminder-banner")).toBeInTheDocument();
		});
		expect(screen.getByTestId("ax-due-badge")).toHaveTextContent("1");

		// Switch to Docs tab and verify welcome.md + AGENTS.md reflection + 1-click download + web conversion
		fireEvent.click(screen.getByTestId("ax-tab-docs"));
		await waitFor(() => {
			expect(screen.getByTestId("ax-doc-item-welcome.md")).toBeInTheDocument();
		});

		const createObjectURL = vi.fn(() => "blob:ax-ui-test");
		const revokeObjectURL = vi.fn();
		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = createObjectURL;
		URL.revokeObjectURL = revokeObjectURL;
		const anchorClickSpy = vi
			.spyOn(HTMLAnchorElement.prototype, "click")
			.mockImplementation(() => {});
		try {
			fireEvent.click(screen.getByTestId("ax-doc-download-btn"));
			await waitFor(() => {
				expect(anchorClickSpy).toHaveBeenCalledTimes(1);
			});
			expect(createObjectURL).toHaveBeenCalledTimes(1);

			fireEvent.click(screen.getByTestId("ax-reflect-agents-btn"));
			await waitFor(() => {
				expect(screen.getByText("AGENTS.md 반영됨")).toBeInTheDocument();
			});

			// Convert doc to interactive web preview -> switches to Vibe tab with sandbox="allow-scripts"
			fireEvent.click(screen.getByTestId("ax-doc-to-web-btn"));
			await waitFor(() => {
				expect(screen.getByTestId("ax-vibe-panel")).toBeInTheDocument();
			});
			const iframe = screen.getByTestId("ax-vibe-iframe");
			expect(iframe).toHaveAttribute("sandbox", "allow-scripts");

			fireEvent.click(screen.getByTestId("ax-vibe-download-btn"));
			await waitFor(() => {
				expect(anchorClickSpy).toHaveBeenCalledTimes(2);
			});
		} finally {
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
		}

		// Verify Naia bridge context and tool registration
		expect(bridge.contexts.some((c) => c.type === "ax-dashboard")).toBe(true);
		expect(bridge.handlers.has("skill_ax_schedule_list")).toBe(true);
		expect(bridge.handlers.has("skill_ax_doc_write")).toBe(true);
	});
});

describe("AxDashboardApp vibe save (review findings 2 and 3)", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;
	let bridge: SpyBridge;

	const swallowRejection = (e: Event) => e.preventDefault();

	beforeEach(() => {
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
		bridge = new SpyBridge();
		window.addEventListener("unhandledrejection", swallowRejection);
	});

	afterEach(() => {
		window.removeEventListener("unhandledrejection", swallowRejection);
		cleanup();
		setWebFsForTests(null);
		vi.restoreAllMocks();
	});

	async function openVibePanel(seedHtml: string) {
		await writeAxDoc(`${AX_VIBE_DIR}/race.html`, seedHtml, fs);
		render(<AxDashboardApp naia={bridge} />);
		fireEvent.click(screen.getByTestId("ax-tab-vibe"));
		await waitFor(() => {
			expect(
				screen.getByTestId("ax-vibe-item-race.html"),
			).toBeInTheDocument();
		});
		fireEvent.click(screen.getByTestId("ax-vibe-item-race.html"));
		await waitFor(() => {
			expect(screen.getByTestId("ax-vibe-iframe")).toBeInTheDocument();
		});
	}

	async function openVibeEditor(seedHtml: string) {
		await openVibePanel(seedHtml);
		fireEvent.click(screen.getByRole("button", { name: "코드 편집" }));
		const editor = screen.getByLabelText("웹 미리보기 코드 편집기");
		await waitFor(() => {
			expect(editor).toHaveValue(seedHtml);
		});
		return editor as HTMLTextAreaElement;
	}

	it("renders the preview through an isolated blob URL instead of srcDoc", async () => {
		const createObjectURL = vi.fn(() => "blob:ax-isolation-test");
		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = createObjectURL;
		URL.revokeObjectURL = vi.fn();
		try {
			await openVibePanel("<h1>v1</h1>");
			expect(createObjectURL).toHaveBeenCalled();
			const iframe = screen.getByTestId("ax-vibe-iframe");
			expect(iframe).toHaveAttribute("src", "blob:ax-isolation-test");
			expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
			expect(iframe).not.toHaveAttribute("srcdoc");
		} finally {
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
		}
	});

	it("keeps edits typed during save instead of overwriting them with the stale read", async () => {
		const editor = await openVibeEditor("<h1>v1</h1>");
		const realWriteBytes = fs.writeBytes.bind(fs);
		let releaseWrite!: () => void;
		const gate = new Promise<void>((resolve) => {
			releaseWrite = resolve;
		});
		const writeSpy = vi
			.spyOn(fs, "writeBytes")
			.mockImplementationOnce((path, data) =>
				gate.then(() => realWriteBytes(path, data)),
			);
		fireEvent.change(editor, { target: { value: "<h1>v2-saving</h1>" } });
		fireEvent.click(screen.getByRole("button", { name: "저장 *" }));
		await waitFor(() => {
			expect(writeSpy).toHaveBeenCalledTimes(1);
		});
		// Type more while the first save is still in flight.
		fireEvent.change(editor, { target: { value: "<h1>v3-newer</h1>" } });
		releaseWrite();
		await waitFor(() => {
			expect(screen.getByRole("button", { name: "저장 *" })).toBeInTheDocument();
		});
		expect(editor).toHaveValue("<h1>v3-newer</h1>");
		expect(await readAxDoc(`${AX_VIBE_DIR}/race.html`, fs)).toBe(
			"<h1>v2-saving</h1>",
		);
	});

	it("ignores a late read from a previously selected file", async () => {
		await writeAxDoc(`${AX_VIBE_DIR}/a.html`, "<h1>A</h1>", fs);
		await writeAxDoc(`${AX_VIBE_DIR}/b.html`, "<h1>B</h1>", fs);
		const createObjectURL = vi.fn(() => "blob:ax-race-test");
		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = createObjectURL;
		URL.revokeObjectURL = vi.fn();
		const realReadText = fs.readText.bind(fs);
		// Resolve with the exact full paths the app requests: the store
		// prefixes the OPFS workspace root, so a bare relative path reads
		// back null and would mask the race.
		const gatedPaths = new Map<string, string>();
		let releaseA!: () => void;
		const gateA = new Promise<string | null>((resolve) => {
			releaseA = () =>
				resolve(
					gatedPaths.get("a") ? realReadText(gatedPaths.get("a")!) : null,
				);
		});
		let releaseB!: () => void;
		const gateB = new Promise<string | null>((resolve) => {
			releaseB = () =>
				resolve(
					gatedPaths.get("b") ? realReadText(gatedPaths.get("b")!) : null,
				);
		});
		// Arm the gates only after the file list has loaded: the listing
		// itself reads file contents, which must not hang. Only the two
		// click reads are ever released; any later refresh-wave re-read of
		// the same files hangs, so it cannot heal the overwrite on unfixed
		// code and mask the race.
		let gateSelectReads = false;
		const gatedCounts = new Map<string, number>();
		const readSpy = vi.spyOn(fs, "readText").mockImplementation(
			(path: string) => {
				if (!gateSelectReads) return realReadText(path);
				const key = String(path).endsWith("/a.html")
					? "a"
					: String(path).endsWith("/b.html")
						? "b"
						: null;
				if (key === null) return realReadText(path);
				const seen = (gatedCounts.get(key) ?? 0) + 1;
				gatedCounts.set(key, seen);
				if (seen > 1) return new Promise<string | null>(() => {});
				if (!gatedPaths.has(key)) gatedPaths.set(key, path);
				return key === "a" ? gateA : gateB;
			},
		);
		try {
			render(<AxDashboardApp naia={bridge} />);
			fireEvent.click(screen.getByTestId("ax-tab-vibe"));
			await waitFor(() => {
				expect(
					screen.getByTestId("ax-vibe-item-a.html"),
				).toBeInTheDocument();
			});
			await waitFor(() => {
				expect(
					screen.getByTestId("ax-vibe-item-b.html"),
				).toBeInTheDocument();
			});
			// Drain seed/notification refresh waves: a concurrent refreshAll
			// re-reads the current selection and would mask the late read.
			let lastCount = readSpy.mock.calls.length;
			let quietSince = Date.now();
			const quietStart = Date.now();
			for (;;) {
				await new Promise((resolve) => setTimeout(resolve, 50));
				const nowCount = readSpy.mock.calls.length;
				if (nowCount !== lastCount) {
					lastCount = nowCount;
					quietSince = Date.now();
				}
				if (Date.now() - quietSince > 400) break;
				if (Date.now() - quietStart > 10000) break;
			}
			gateSelectReads = true;
			fireEvent.click(screen.getByTestId("ax-vibe-item-a.html"));
			await waitFor(() => {
				expect(readSpy).toHaveBeenCalled();
			});
			fireEvent.click(screen.getByTestId("ax-vibe-item-b.html"));
			releaseB();
			const editor = await waitForEditorValue("<h1>B</h1>");
			releaseA();
			// Poll briefly: on unfixed code the late read overwrites the
			// editor within milliseconds. Refresh waves stay gated, so no
			// later re-read can mask the flip.
			let flipped = false;
			for (let i = 0; i < 10; i += 1) {
				await new Promise((resolve) => setTimeout(resolve, 10));
				if ((editor as HTMLTextAreaElement).value !== "<h1>B</h1>") {
					flipped = true;
					break;
				}
			}
			expect(flipped).toBe(false);
			expect(editor).toHaveValue("<h1>B</h1>");
		} finally {
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
		}
	});

	it("keeps text typed while the selected file is still loading", async () => {
		await writeAxDoc(`${AX_VIBE_DIR}/slow.html`, "<h1>slow</h1>", fs);
		const realReadText = fs.readText.bind(fs);
		let gatedPath: string | null = null;
		let releaseRead!: () => void;
		const gate = new Promise<string | null>((resolve) => {
			releaseRead = () => resolve(gatedPath ? realReadText(gatedPath) : null);
		});
		let gateSelectReads = false;
		vi.spyOn(fs, "readText").mockImplementation((path: string) => {
			if (gateSelectReads && String(path).endsWith("/slow.html")) {
				gatedPath ??= path;
				return gate;
			}
			return realReadText(path);
		});
		render(<AxDashboardApp naia={bridge} />);
		fireEvent.click(screen.getByTestId("ax-tab-vibe"));
		await waitFor(() => {
			expect(
				screen.getByTestId("ax-vibe-item-slow.html"),
			).toBeInTheDocument();
		});
		gateSelectReads = true;
		fireEvent.click(screen.getByTestId("ax-vibe-item-slow.html"));
		fireEvent.click(screen.getByRole("button", { name: "코드 편집" }));
		const editor = screen.getByLabelText("웹 미리보기 코드 편집기");
		fireEvent.change(editor, { target: { value: "<h1>typed</h1>" } });
		releaseRead();
		await waitFor(() => {
			expect(screen.getByRole("button", { name: "저장 *" })).toBeInTheDocument();
		});
		expect(editor).toHaveValue("<h1>typed</h1>");
	});

	async function waitForEditorValue(value: string) {
		fireEvent.click(screen.getByRole("button", { name: "코드 편집" }));
		const editor = screen.getByLabelText("웹 미리보기 코드 편집기");
		await waitFor(() => {
			expect(editor).toHaveValue(value);
		});
		return editor as HTMLTextAreaElement;
	}

	it("shows a failure notice, keeps the draft, and succeeds on retry", async () => {
		const editor = await openVibeEditor("<h1>v1</h1>");
		vi.spyOn(fs, "writeBytes").mockRejectedValueOnce(
			new Error("OPFS quota exceeded (test)"),
		);
		fireEvent.change(editor, { target: { value: "<h1>v2</h1>" } });
		fireEvent.click(screen.getByRole("button", { name: "저장 *" }));
		await waitFor(() => {
			expect(screen.getByText(/저장 실패/)).toBeInTheDocument();
		});
		expect(editor).toHaveValue("<h1>v2</h1>");
		expect(await readAxDoc(`${AX_VIBE_DIR}/race.html`, fs)).toBe("<h1>v1</h1>");
		fireEvent.click(screen.getByRole("button", { name: "저장 *" }));
		await waitFor(() => {
			expect(screen.getByRole("button", { name: "저장됨" })).toBeInTheDocument();
		});
		expect(await readAxDoc(`${AX_VIBE_DIR}/race.html`, fs)).toBe("<h1>v2</h1>");
	});
});

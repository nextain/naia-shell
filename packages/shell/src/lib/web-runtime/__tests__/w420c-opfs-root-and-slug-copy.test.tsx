// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../i18n";
import { setWebAssetsModeForTests } from "../web-assets";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../kiosk-demo/flag", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../kiosk-demo/flag")>();
	return {
		...actual,
		isKioskDemo: () => false,
	};
});

let mockAdkStatus: { phase: "idle" | "booting" | "ready" | "error"; message: string } = {
	phase: "idle",
	message: "",
};

vi.mock("../web-adk-status", () => ({
	getWebAdkStatus: () => mockAdkStatus,
	subscribeWebAdkStatus: () => () => {},
}));

vi.mock("../../../apps/workspace/WebVivariTerminalPanel", () => ({
	WebVivariTerminalPanel: () => null,
}));

import WebWorkspace from "../../../apps/workspace/WebWorkspace";
import { WebSlugOwnerGuard } from "../../../components/WebSlugOwnerGuard";

interface MockDirNode {
	kind: "directory";
	name: string;
	children: Map<string, MockDirNode | MockFileNode>;
	values: () => AsyncIterableIterator<MockDirNode | MockFileNode>;
	entries: () => AsyncIterableIterator<[string, MockDirNode | MockFileNode]>;
	isSameEntry: (other: unknown) => Promise<boolean>;
	getDirectoryHandle: (name: string, opts?: { create?: boolean }) => Promise<MockDirNode>;
	getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<MockFileNode>;
	removeEntry: (name: string) => Promise<void>;
}

interface MockFileNode {
	kind: "file";
	name: string;
	content: Uint8Array;
	getFile: () => Promise<File>;
	createWritable: () => Promise<{
		write: (data: BufferSource | Blob | string) => Promise<void>;
		close: () => Promise<void>;
	}>;
}

function makeFileNode(name: string, text = ""): MockFileNode {
	const node: MockFileNode = {
		kind: "file",
		name,
		content: new TextEncoder().encode(text),
		async getFile() {
			return new File([node.content.slice()], name);
		},
		async createWritable() {
			const chunks: Uint8Array[] = [];
			return {
				async write(data) {
					if (typeof data === "string") {
						chunks.push(new TextEncoder().encode(data));
					} else if (data instanceof Blob) {
						chunks.push(new Uint8Array(await data.arrayBuffer()));
					} else if (ArrayBuffer.isView(data)) {
						chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
					} else {
						chunks.push(new Uint8Array(data));
					}
				},
				async close() {
					const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
					const merged = new Uint8Array(total);
					let offset = 0;
					for (const c of chunks) {
						merged.set(c, offset);
						offset += c.byteLength;
					}
					node.content = merged;
				},
			};
		},
	};
	return node;
}

function makeDirNode(name: string): MockDirNode {
	const children = new Map<string, MockDirNode | MockFileNode>();
	const dir: MockDirNode = {
		kind: "directory",
		name,
		children,
		async *values() {
			for (const entry of children.values()) {
				yield entry;
			}
		},
		async *entries() {
			for (const entry of children.entries()) {
				yield entry;
			}
		},
		async isSameEntry(other: unknown) {
			return other === dir;
		},
		async getDirectoryHandle(childName: string, opts?: { create?: boolean }) {
			const hit = children.get(childName);
			if (hit && hit.kind === "directory") return hit;
			if (opts?.create) {
				const created = makeDirNode(childName);
				children.set(childName, created);
				return created;
			}
			throw new DOMException(`Directory ${childName} not found`, "NotFoundError");
		},
		async removeEntry(childName: string) {
			children.delete(childName);
		},
		async getFileHandle(childName: string, opts?: { create?: boolean }) {
			const hit = children.get(childName);
			if (hit && hit.kind === "file") return hit;
			if (opts?.create) {
				const created = makeFileNode(childName);
				children.set(childName, created);
				return created;
			}
			throw new DOMException(`File ${childName} not found`, "NotFoundError");
		},
	};
	return dir;
}

describe("Wave 4.20c: OPFS root create + importAvailable banner + slug guard /u copy", () => {
	const originalStorage = navigator.storage;
	const originalLocks = navigator.locks;

	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
		mockAdkStatus = { phase: "idle", message: "" };
	});

	afterEach(async () => {
		cleanup();
		setWebAssetsModeForTests(false);
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: originalStorage,
		});
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: originalLocks,
		});
		vi.restoreAllMocks();
		await setLocale("ko");
	});

	it("opens OPFS naia-adk with { create: true } on fresh storage and does not show false importUnavailable banner when ADK phase is not ready", async () => {
		const opfsRoot = makeDirNode("");
		const getDirSpy = vi.spyOn(opfsRoot, "getDirectoryHandle");

		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: {
				getDirectory: vi.fn().mockResolvedValue(opfsRoot),
			},
		});
		Object.defineProperty(navigator, "locks", {
			configurable: true,
			value: {
				request: vi.fn((_name: string, cb: () => unknown) => Promise.resolve(cb())),
			},
		});

		render(<WebWorkspace />);

		await waitFor(() => {
			expect(getDirSpy).toHaveBeenCalledWith("naia-adk", { create: true });
		});

		await waitFor(() => {
			expect(screen.getByTestId("web-workspace-new-folder")).not.toBeDisabled();
		});

		await waitFor(() => {
			expect(
				screen.queryByText(t("webExplorer.importUnavailable")),
			).not.toBeInTheDocument();
		});
		expect(
			screen.queryByText("파일을 가져올 브라우저 저장소를 열 수 없습니다."),
		).not.toBeInTheDocument();
	});

	it("shows naia.land/visual-agent/{slug} without /u/ references and navigates to /app (ko & en)", async () => {
		const assignMock = vi.fn();
		const originalLocation = window.location;
		Object.defineProperty(window, "location", {
			configurable: true,
			value: {
				...originalLocation,
				assign: assignMock,
			},
		});

		try {
			for (const decision of [
				{ status: "login_required" as const, slug: "demo-user", ownerUserId: "usr_1" },
				{
					status: "forbidden_not_owner" as const,
					slug: "demo-user",
					ownerUserId: "usr_1",
					currentUserId: "usr_2",
				},
				{ status: "not_found" as const, slug: "missing-user" },
			]) {
				await setLocale("ko");
				const { unmount } = render(<WebSlugOwnerGuard decision={decision} />);
				const guard = screen.getByTestId("web-slug-owner-guard");
				expect(guard.textContent).toContain(`naia.land/visual-agent/${decision.slug}`);
				expect(guard.textContent).not.toContain("naia.land/u/");
				expect(guard.textContent).not.toContain("(/u)");
				expect(guard.textContent).not.toContain("공용 웹 나이아");
				expect(guard.textContent).not.toContain("로그인 없이 무료 체험");

				if (
					decision.status === "login_required" ||
					decision.status === "forbidden_not_owner"
				) {
					expect(screen.getByTestId("web-slug-owner-login-btn")).toHaveTextContent(
						"주인 계정으로 로그인",
					);
				}

				const goMyNaiaBtn = screen.getByTestId("web-slug-go-public-app-btn");
				expect(goMyNaiaBtn).toHaveTextContent("내 나이아로 이동 (/app)");
				fireEvent.click(goMyNaiaBtn);
				expect(assignMock).toHaveBeenLastCalledWith("/app");
				unmount();

				await setLocale("en");
				const enRender = render(<WebSlugOwnerGuard decision={decision} />);
				const enGuard = screen.getByTestId("web-slug-owner-guard");
				expect(enGuard.textContent).toContain(`naia.land/visual-agent/${decision.slug}`);
				expect(enGuard.textContent).not.toContain("naia.land/u/");
				expect(enGuard.textContent).not.toContain("(/u)");
				expect(enGuard.textContent).not.toContain("at /u");
				expect(screen.getByTestId("web-slug-go-public-app-btn").textContent).toContain("(/app)");
				enRender.unmount();
			}
		} finally {
			Object.defineProperty(window, "location", {
				configurable: true,
				value: originalLocation,
			});
		}
	});
});

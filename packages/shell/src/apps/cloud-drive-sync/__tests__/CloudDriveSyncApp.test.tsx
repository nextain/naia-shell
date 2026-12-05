// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appRegistry, NoopContextBridge } from "../../../lib/app-registry";
import { webAdkOpfsPath } from "../../../lib/web-runtime/web-adk-path";
import {
	type WebFs,
	setLocalBridgeWebFs,
	setWebFsForTests,
} from "../../../lib/web-runtime/web-fs";
import { CloudDriveSyncApp } from "../CloudDriveSyncApp";
import {
	CLOUD_DRIVE_SYNC_APP_ID,
	NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR,
	syncCloudDriveSyncEntitlement,
} from "../index";
import type { CloudDriveAdapter, RemoteFileEntry } from "../types";

afterEach(() => {
	cleanup();
	document.documentElement.lang = "";
	vi.restoreAllMocks();
});

function createMockEnv() {
	const files = new Map<string, Uint8Array>();
	files.set("naia-adk/work/hello.txt", new TextEncoder().encode("hello"));

	const webFs: WebFs = {
		async readText(path) {
			const d = files.get(path);
			return d ? new TextDecoder().decode(d) : null;
		},
		async readBytes(path) {
			const d = files.get(path);
			return d ? new Uint8Array(d) : null;
		},
		async writeBytes(path, data) {
			files.set(
				path,
				typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data),
			);
		},
		async exists(path) {
			return (
				files.has(path) ||
				Array.from(files.keys()).some((k) => k.startsWith(`${path}/`))
			);
		},
		async ensureDir() {},
		async listEntries(path) {
			const prefix = `${path}/`;
			const out = new Set<string>();
			for (const k of files.keys()) {
				if (k.startsWith(prefix)) {
					out.add(k.slice(prefix.length).split("/")[0]);
				}
			}
			return Array.from(out);
		},
	};

	const remote = new Map<string, { entry: RemoteFileEntry; data: Uint8Array }>();
	const adapterFactory = vi.fn((provider: "google-drive" | "onedrive"): CloudDriveAdapter => ({
		id: provider,
		async listFiles() {
			return Array.from(remote.values()).map((r) => r.entry);
		},
		async downloadFile(id) {
			for (const r of remote.values()) {
				if (r.entry.id === id) return new Uint8Array(r.data);
			}
			throw new Error("not found");
		},
		async uploadFile(path, data, opts) {
			const entry: RemoteFileEntry = {
				id: `rem-${path}`,
				path,
				size: data.byteLength,
				modifiedTime: "2026-12-01T00:00:00Z",
				sha256: opts?.sha256,
			};
			remote.set(path, { entry, data: new Uint8Array(data) });
			return entry;
		},
		async deleteFile() {},
		async ensureFolder(p) {
			return p;
		},
	}));

	return { webFs, adapterFactory };
}

describe("CloudDriveSyncApp", () => {
	it("defines descriptor with expected id and skill_cloud_drive_sync tool at tier 2, gated behind entitlement", () => {
		expect(NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR.id).toBe(
			"land.naia.cloud-drive-sync",
		);
		const syncTool = NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR.tools?.find(
			(t) => t.name === "skill_cloud_drive_sync",
		);
		expect(syncTool).toBeDefined();
		expect(syncTool?.tier).toBe(2);

		// Entitlement gate controls registration in appRegistry
		expect(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID)).toBeUndefined();
		syncCloudDriveSyncEntitlement(true);
		expect(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID)).toBe(
			NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR,
		);
		syncCloudDriveSyncEntitlement(false);
		expect(appRegistry.get(CLOUD_DRIVE_SYNC_APP_ID)).toBeUndefined();
	});

	it("displays default roots checked and optional naia-settings/knowledge unchecked by default, while hiding org/conversation/private roots", () => {
		const { webFs, adapterFactory } = createMockEnv();
		render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={adapterFactory}
				initialAccessToken="test-token"
			/>,
		);

		expect(screen.getByText("work/")).toBeTruthy();
		expect(screen.getByText("personal/work/")).toBeTruthy();
		expect(screen.getByText("memory-personal.json")).toBeTruthy();
		expect(
			screen.getByText("naia-settings/ (개인 설정 · 민감 키 제외)"),
		).toBeTruthy();
		expect(screen.getByText("knowledge/")).toBeTruthy();

		const settingsCheckbox = screen.getByTestId(
			"cds-root-naia-settings",
		) as HTMLInputElement;
		expect(settingsCheckbox.checked).toBe(false);

		expect(screen.queryByText(/conversations/)).toBeNull();
		expect(screen.queryByText(/orgs/)).toBeNull();
		expect(screen.queryByText(/data-private/)).toBeNull();
	});

	it("includes naia-settings in dry-run plan only when opted in via checkbox and excludes sensitive files", async () => {
		const { webFs, adapterFactory } = createMockEnv();
		await webFs.writeBytes(
			"naia-adk/naia-settings/config.json",
			JSON.stringify({ persona: "naia", openaiApiKey: "sk-hidden" }),
		);
		await webFs.writeBytes(
			"naia-adk/naia-settings/.keys/k.dpapi",
			"secret-dpapi",
		);
		await webFs.writeBytes(
			"naia-adk/naia-settings/auth.json",
			'{"accessToken":"secret"}',
		);

		render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={adapterFactory}
				initialAccessToken="test-token"
			/>,
		);

		// Default (unchecked): naia-settings/config.json should not be in preview
		fireEvent.click(screen.getByRole("button", { name: /미리보기/i }));
		await waitFor(() => {
			expect(screen.getByText(/work\/hello\.txt/)).toBeTruthy();
		});
		expect(screen.queryByText(/naia-settings\/config\.json/)).toBeNull();

		// Opt-in: check naia-settings checkbox and re-run preview
		const settingsCheckbox = screen.getByTestId(
			"cds-root-naia-settings",
		) as HTMLInputElement;
		fireEvent.click(settingsCheckbox);
		expect(settingsCheckbox.checked).toBe(true);

		fireEvent.click(screen.getByRole("button", { name: /미리보기/i }));
		await waitFor(() => {
			expect(screen.getByText(/naia-settings\/config\.json/)).toBeTruthy();
		});
		expect(screen.queryByText(/\.keys\/k\.dpapi/)).toBeNull();
		expect(screen.queryByText(/auth\.json/)).toBeNull();
	});

	it("renders tabs, switches provider, previews dry-run, and executes sync", async () => {
		const { webFs, adapterFactory } = createMockEnv();
		render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={adapterFactory}
				initialAccessToken="test-token"
			/>,
		);

		expect(screen.getByRole("tab", { name: /Google Drive/i })).toBeTruthy();
		expect(screen.getByRole("tab", { name: /OneDrive/i })).toBeTruthy();

		// Switch to OneDrive tab
		fireEvent.click(screen.getByRole("tab", { name: /OneDrive/i }));
		expect(
			screen.getByRole("tab", { name: /OneDrive/i }).getAttribute("aria-selected"),
		).toBe("true");

		// Preview Dry-Run
		fireEvent.click(screen.getByRole("button", { name: /미리보기/i }));
		await waitFor(() => {
			expect(screen.getByText(/work\/hello\.txt/)).toBeTruthy();
		});

		// Execute Sync
		fireEvent.click(screen.getByRole("button", { name: /지금 동기화/i }));
		await waitFor(() => {
			expect(screen.getAllByText(/동기화 완료/).length).toBeGreaterThan(0);
		});
	});

	it("toggles 4-step in-app usage guide panel via cds-guide-toggle", () => {
		const { webFs, adapterFactory } = createMockEnv();
		render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={adapterFactory}
			/>,
		);

		const toggleBtn = screen.getByTestId("cds-guide-toggle");
		expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("cds-guide-panel")).toBeNull();

		// Open guide panel
		fireEvent.click(toggleBtn);
		expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
		const panel = screen.getByTestId("cds-guide-panel");
		expect(panel.textContent).toContain("Google Drive / OneDrive 제공자 선택");
		expect(panel.textContent).toContain("OAuth 연결 (또는 액세스 토큰 입력)");
		expect(panel.textContent).toContain("동기화 대상 프로필·폴더 선택");
		expect(panel.textContent).toContain("Dry-Run(미리보기) 확인 후 동기화 실행");

		// Close guide panel
		fireEvent.click(toggleBtn);
		expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("cds-guide-panel")).toBeNull();
	});

	it("renders cds-manual-link with locale-aware relative path and zero hardcoded naia.land domain", () => {
		const { webFs, adapterFactory } = createMockEnv();

		// Supported locale from document.documentElement.lang
		document.documentElement.lang = "ko-KR";
		const { unmount: unmountKo } = render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={adapterFactory}
			/>,
		);
		const koLink = screen.getByTestId("cds-manual-link") as HTMLAnchorElement;
		expect(koLink.getAttribute("href")).toBe("/ko/manual/cloud-drive-sync");
		expect(koLink.getAttribute("href")).not.toContain("naia.land");
		expect(koLink.getAttribute("target")).toBe("_blank");
		expect(koLink.getAttribute("rel")).toBe("noopener noreferrer");
		unmountKo();

		// Another supported locale (ja-JP -> ja)
		document.documentElement.lang = "ja-JP";
		const { unmount: unmountJa } = render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={adapterFactory}
			/>,
		);
		expect(
			screen.getByTestId("cds-manual-link").getAttribute("href"),
		).toBe("/ja/manual/cloud-drive-sync");
		unmountJa();

		// Unsupported locale falls back to en
		document.documentElement.lang = "sv-SE";
		const { unmount: unmountFallback } = render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={adapterFactory}
			/>,
		);
		expect(
			screen.getByTestId("cds-manual-link").getAttribute("href"),
		).toBe("/en/manual/cloud-drive-sync");
		unmountFallback();

		// Empty lang and empty navigator.language defaults to ko
		document.documentElement.lang = "";
		vi.spyOn(window.navigator, "language", "get").mockReturnValue("");
		render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={adapterFactory}
			/>,
		);
		expect(
			screen.getByTestId("cds-manual-link").getAttribute("href"),
		).toBe("/ko/manual/cloud-drive-sync");
	});

	it("collapses Client ID input into cds-oauth-advanced when default Client ID is set and shows cds-oauth-missing-hint when unset", () => {
		const { webFs, adapterFactory } = createMockEnv();

		// Configured for Google Drive, unset for OneDrive
		const { unmount } = render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={adapterFactory}
				defaultClientIds={{ "google-drive": "google-default-client-id" }}
			/>,
		);

		const advanced = screen.getByTestId(
			"cds-oauth-advanced",
		) as HTMLDetailsElement;
		expect(advanced.tagName).toBe("DETAILS");
		expect(advanced.open).toBe(false);
		expect(screen.queryByTestId("cds-oauth-missing-hint")).toBeNull();
		expect(screen.getByRole("button", { name: /OAuth 연결/i })).toBeTruthy();

		// Switch to OneDrive (unset default Client ID)
		fireEvent.click(screen.getByRole("tab", { name: /OneDrive/i }));
		expect(screen.queryByTestId("cds-oauth-advanced")).toBeNull();
		expect(screen.getByTestId("cds-oauth-missing-hint")).toBeTruthy();
		const oneDriveInput = screen.getByPlaceholderText(
			"Microsoft Entra Client ID",
		) as HTMLInputElement;
		expect(oneDriveInput.value).toBe("");
		fireEvent.change(oneDriveInput, { target: { value: "custom-od-id" } });
		expect(oneDriveInput.value).toBe("custom-od-id");
		unmount();

		// Unset for default Google Drive tab
		render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={adapterFactory}
			/>,
		);
		expect(screen.queryByTestId("cds-oauth-advanced")).toBeNull();
		expect(screen.getByTestId("cds-oauth-missing-hint")).toBeTruthy();
		expect(screen.getByPlaceholderText("Google OAuth Client ID")).toBeTruthy();
	});

	it("persists custom remote folder path per provider and passes sanitized folder to adapterFactory", async () => {
		localStorage.clear();
		const { webFs, adapterFactory } = createMockEnv();
		const spyFactory = vi.fn(
			(
				provider: "google-drive" | "onedrive",
				token: string,
				remoteFolder?: string,
			) => {
				void token;
				void remoteFolder;
				return adapterFactory(provider);
			},
		);

		render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={spyFactory}
				initialAccessToken="tok-folder-test"
			/>,
		);

		fireEvent.click(screen.getByRole("tab", { name: /OneDrive/i }));
		const folderInput = screen.getByTestId(
			"cds-remote-folder-input",
		) as HTMLInputElement;
		expect(folderInput.value).toBe("NaiaADK");
		fireEvent.change(folderInput, {
			target: { value: "/Documents/../NaiaADK/luke-adk/" },
		});
		expect(folderInput.value).toBe("/Documents/../NaiaADK/luke-adk/");

		fireEvent.click(screen.getByRole("button", { name: /미리보기/i }));
		await vi.waitFor(() => {
			expect(spyFactory).toHaveBeenCalledWith(
				"onedrive",
				"tok-folder-test",
				"Documents/NaiaADK/luke-adk",
			);
		});
		localStorage.clear();
	});

	it("defaults to cloud-canonical strategy and shows existing ADK folder banner on preview", async () => {
		localStorage.clear();
		const { webFs, adapterFactory } = createMockEnv();
		const existingRemoteAdapter = adapterFactory("onedrive");
		await existingRemoteAdapter.uploadFile(
			"work/hello.txt",
			new TextEncoder().encode("cloud-canonical-version"),
		);

		render(
			<CloudDriveSyncApp
				bridge={new NoopContextBridge()}
				webFs={webFs}
				adapterFactory={() => existingRemoteAdapter}
				initialAccessToken="tok-canonical-test"
			/>,
		);

		const cloudCanonicalRadio = screen.getByTestId(
			"cds-initial-strategy-cloud-canonical",
		) as HTMLInputElement;
		expect(cloudCanonicalRadio.checked).toBe(true);

		fireEvent.click(screen.getByRole("button", { name: /미리보기/i }));
		await waitFor(() => {
			expect(screen.getByTestId("cds-initial-canonical-banner")).toBeTruthy();
		});
		expect(
			screen.getByTestId("cds-initial-canonical-banner").textContent,
		).toContain("기존 클라우드 ADK 폴더가 감지되었습니다");
		expect(screen.getByText(/\[download\]/)).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: /지금 동기화/i }));
		await waitFor(() => {
			expect(screen.getByTestId("cds-opfs-overwrite-warning")).toBeTruthy();
		});
		// Local OPFS must remain intact before explicit confirmation
		expect(await webFs.readText(webAdkOpfsPath("work/hello.txt"))).toBe("hello");

		// Confirm overwrite -> Cloud canonical overwrites OPFS cleanly
		fireEvent.click(screen.getByTestId("cds-confirm-overwrite"));
		await waitFor(() => {
			expect(screen.getAllByText(/내려받기 1, 충돌 0/).length).toBeGreaterThan(0);
		});
		expect(await webFs.readText(webAdkOpfsPath("work/hello.txt"))).toBe(
			"cloud-canonical-version",
		);
		localStorage.clear();
	});

	it("bypasses mounted localBridgeFs (avoiding local_bridge_fs_http_404) and syncs browser OPFS", async () => {
		localStorage.clear();
		const { webFs, adapterFactory } = createMockEnv();
		const failingBridgeFs: WebFs = {
			async readText() {
				throw new Error("local_bridge_fs_http_404");
			},
			async writeBytes() {
				throw new Error("local_bridge_fs_http_404");
			},
			async exists() {
				throw new Error("local_bridge_fs_http_404");
			},
			async ensureDir() {
				throw new Error("local_bridge_fs_http_404");
			},
		};
		setWebFsForTests(webFs);
		setLocalBridgeWebFs(failingBridgeFs);
		try {
			render(
				<CloudDriveSyncApp
					bridge={new NoopContextBridge()}
					adapterFactory={adapterFactory}
					initialAccessToken="tok-bypass-bridge"
				/>,
			);
			fireEvent.click(screen.getByRole("button", { name: /미리보기/i }));
			await waitFor(() => {
				expect(screen.getByText(/work\/hello\.txt/)).toBeTruthy();
			});
			expect(screen.queryByText(/local_bridge_fs_http_404/)).toBeNull();
		} finally {
			setLocalBridgeWebFs(null);
			setWebFsForTests(null);
			localStorage.clear();
		}
	});
});

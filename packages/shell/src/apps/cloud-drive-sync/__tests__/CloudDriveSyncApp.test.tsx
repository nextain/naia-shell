// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appRegistry, NoopContextBridge } from "../../../lib/app-registry";
import type { WebFs } from "../../../lib/web-runtime/web-fs";
import { CloudDriveSyncApp } from "../CloudDriveSyncApp";
import {
	CLOUD_DRIVE_SYNC_APP_ID,
	NAIA_CLOUD_DRIVE_SYNC_DESCRIPTOR,
	syncCloudDriveSyncEntitlement,
} from "../index";
import type { CloudDriveAdapter, RemoteFileEntry } from "../types";

afterEach(() => {
	cleanup();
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
});

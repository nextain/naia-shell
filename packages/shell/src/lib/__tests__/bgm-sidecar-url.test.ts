import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockInvoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({
	invoke: mockInvoke,
}));

import {
	BGM_SIDECAR_BASE_URL,
	ensureBgmSidecar,
	resetBgmSidecarBaseUrl,
} from "../bgm-sidecar-url";
import { setDesktopWebCoreForTests } from "../web-runtime/mas-web-core";

describe("ensureBgmSidecar", () => {
	beforeEach(() => {
		mockInvoke.mockReset();
		resetBgmSidecarBaseUrl();
		setDesktopWebCoreForTests(null);
	});

	afterEach(() => {
		setDesktopWebCoreForTests(null);
	});

	it("uses the native sidecar's actual port", async () => {
		mockInvoke.mockResolvedValue({ ready: true, port: 18901 });
		await expect(ensureBgmSidecar()).resolves.toBe("http://127.0.0.1:18901");
		expect(mockInvoke).toHaveBeenCalledWith("ensure_bgm_server");
	});

	it("skips invoke('ensure_bgm_server') when Desktop WebCore is active", async () => {
		setDesktopWebCoreForTests(true);
		await expect(ensureBgmSidecar()).resolves.toBe(BGM_SIDECAR_BASE_URL);
		expect(mockInvoke).not.toHaveBeenCalled();
	});

	it("surfaces a failed native readiness result", async () => {
		mockInvoke.mockResolvedValue({
			ready: false,
			port: 0,
			error: "port 18891 occupied",
		});
		await expect(ensureBgmSidecar()).rejects.toThrow("port 18891 occupied");
	});

	it("surfaces native launch failures", async () => {
		mockInvoke.mockRejectedValue(new Error("owned health check failed"));
		await expect(ensureBgmSidecar()).rejects.toThrow("owned health check failed");
	});
});

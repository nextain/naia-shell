// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	hasPending: vi.fn((): boolean => false),
	autoPair: vi.fn(async (): Promise<boolean> => false),
	reconnect: vi.fn(async (): Promise<boolean> => false),
}));

vi.mock("../local-bridge-hash", async (importOriginal) => ({
	...(await importOriginal<typeof import("../local-bridge-hash")>()),
	hasPendingLocalBridgeHashDiscovery: mocks.hasPending,
}));

vi.mock("../local-bridge-autopair", () => ({
	runPendingLocalBridgeAutoPair: mocks.autoPair,
}));

vi.mock("../local-bridge-reconnect", () => ({
	reconnectPersistedLocalBridgeOnBoot: mocks.reconnect,
}));

import { bootWebRuntimeAndModel } from "../auto-install";
import { useAppStore } from "../../../stores/app";

function bootDeps() {
	return {
		installRuntime: () => {},
		consumeAuthCallback: async () => {},
		syncPortalSession: async () => {},
		checkAdkStartup: async () => {},
		isLoginRequired: () => false,
		isAuthenticated: () => true,
		startModel: async () => {},
		subscribeAuthChanged: () => () => {},
	};
}

beforeEach(() => {
	mocks.hasPending.mockReset();
	mocks.autoPair.mockReset();
	mocks.reconnect.mockReset();
	mocks.hasPending.mockReturnValue(false);
	mocks.autoPair.mockResolvedValue(false);
	mocks.reconnect.mockResolvedValue(false);
	useAppStore.getState().setRequestedSettingsTab(null);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("bootWebRuntimeAndModel bridge-first order", () => {
	it("runs auto-pair first when a loopback deeplink is pending, skips reconnect, and opens brain settings tab", async () => {
		mocks.hasPending.mockReturnValue(true);
		mocks.autoPair.mockResolvedValue(true);

		const res = await bootWebRuntimeAndModel(bootDeps());
		expect(res.startedImmediately).toBe(true);
		expect(mocks.autoPair).toHaveBeenCalledTimes(1);
		expect(mocks.reconnect).not.toHaveBeenCalled();
		expect(useAppStore.getState().requestedSettingsTab).toBe("brain");
	});

	it("falls back to reconnect when auto-pair does not succeed", async () => {
		mocks.hasPending.mockReturnValue(true);
		mocks.autoPair.mockResolvedValue(false);

		await bootWebRuntimeAndModel(bootDeps());
		expect(mocks.autoPair).toHaveBeenCalledTimes(1);
		expect(mocks.reconnect).toHaveBeenCalledTimes(1);
	});

	it("only reconnects when no deeplink is pending", async () => {
		mocks.hasPending.mockReturnValue(false);

		await bootWebRuntimeAndModel(bootDeps());
		expect(mocks.autoPair).not.toHaveBeenCalled();
		expect(mocks.reconnect).toHaveBeenCalledTimes(1);
	});
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../lib/web-runtime/web-auth";
import * as webLoginPrompt from "../../lib/web-runtime/web-login-prompt";
import {
	resetWebModelStatusForTests,
	setWebModelStatus,
} from "../../lib/web-runtime/web-model-status";
import { WebRuntimeHarnessBar } from "../WebRuntimeHarnessBar";

describe("WebRuntimeHarnessBar — CEO Option 1 cloud brain default", () => {
	beforeEach(() => {
		localStorage.clear();
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		setWebAssetsModeForTests(true);
		resetWebModelStatusForTests();
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		setWebAssetsModeForTests(null);
		resetWebModelStatusForTests();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("shows cloudBrain (not initBrain) when unauthenticated with provider=nextain, and clicking opens cloud-llm login prompt", () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "nextain", model: "naia-pro" }),
		);
		const promptSpy = vi
			.spyOn(webLoginPrompt, "openWebLoginPrompt")
			.mockImplementation(() => {});

		render(<WebRuntimeHarnessBar />);

		const badge = screen.getByTestId("web-brain-status-badge");
		expect(badge.textContent).toBe(t("harnessBar.cloudBrain"));
		expect(badge.textContent).not.toBe(t("harnessBar.initBrain"));
		expect(badge.getAttribute("title")).toBe(t("harnessBar.cloudBrainTitle"));

		fireEvent.click(badge);
		expect(promptSpy).toHaveBeenCalledWith("cloud-llm");
	});

	it("shows cloudBrain when unauthenticated and no config is stored yet", () => {
		render(<WebRuntimeHarnessBar />);

		const badge = screen.getByTestId("web-brain-status-badge");
		expect(badge.textContent).toBe(t("harnessBar.cloudBrain"));
		expect(badge.textContent).not.toBe(t("harnessBar.initBrain"));
	});

	it("shows WebGPU status only when provider=webllm", () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "webllm", model: "gemma" }),
		);
		setWebModelStatus({ phase: "loading", progress: 0 });

		const { rerender } = render(<WebRuntimeHarnessBar />);
		expect(screen.getByTestId("web-brain-status-badge").textContent).toBe(
			t("harnessBar.initBrain"),
		);

		setWebModelStatus({ phase: "ready", progress: 1 });
		rerender(<WebRuntimeHarnessBar />);
		expect(screen.getByTestId("web-brain-status-badge").textContent).toBe(
			t("harnessBar.localBrain"),
		);

		setWebModelStatus({ phase: "error", progress: 0, errorKind: "no-webgpu" });
		rerender(<WebRuntimeHarnessBar />);
		expect(screen.getByTestId("web-brain-status-badge").textContent).toBe(
			t("harnessBar.checkBrain"),
		);
	});

	it("keeps cloudBrain when authenticated with provider=nextain", () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ provider: "nextain", model: "naia-pro" }),
		);
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_token_123");

		render(<WebRuntimeHarnessBar />);
		expect(screen.getByTestId("web-brain-status-badge").textContent).toBe(
			t("harnessBar.cloudBrain"),
		);
	});
});

// @vitest-environment jsdom
/**
 * alpha-bridge-web-approval-1211 (4나): the manual (terminal) run guidance
 * must mention --allow-exec / --allow-browser with ko+en translation keys.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n";
import { LocalBridgeSettingsSection } from "../LocalBridgeSettingsSection";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import {
	setLocalBridgeAgent,
	setWebChatEngine,
} from "../../lib/web-runtime/web-engine-select";
import { clearLocalBridgeToken } from "../../lib/web-runtime/local-bridge-client";

describe("LocalBridgeSettingsSection manual exec/browser guidance", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		clearLocalBridgeToken();
		setLocalBridgeAgent(null);
		setWebChatEngine("direct");
	});

	afterEach(async () => {
		cleanup();
		vi.restoreAllMocks();
		setWebAssetsModeForTests(null);
		await setLocale("en");
	});

	it("manual run panel mentions --allow-exec and --allow-browser (ko)", async () => {
		await setLocale("ko");
		render(<LocalBridgeSettingsSection />);
		fireEvent.click(screen.getByTestId("local-bridge-manual-toggle"));
		const panel = screen.getByTestId("local-bridge-manual-panel");
		expect(panel.textContent).toContain("--allow-exec");
		expect(panel.textContent).toContain("--allow-browser");
		const note = screen.getByTestId("local-bridge-manual-approval-note");
		expect(note.textContent ?? "").toMatch(/명령|브라우저/);
	});

	it("manual run panel mentions --allow-exec and --allow-browser (en)", async () => {
		await setLocale("en");
		render(<LocalBridgeSettingsSection />);
		fireEvent.click(screen.getByTestId("local-bridge-manual-toggle"));
		const panel = screen.getByTestId("local-bridge-manual-panel");
		expect(panel.textContent).toContain("--allow-exec");
		expect(panel.textContent).toContain("--allow-browser");
		const note = screen.getByTestId("local-bridge-manual-approval-note");
		expect(note.textContent ?? "").toMatch(/command|browser/i);
	});
});

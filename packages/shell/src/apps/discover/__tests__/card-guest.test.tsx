// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toggleWebCharacterCard } from "../../../components/WebRuntimeHarnessBar";
import { appRegistry } from "../../../lib/app-registry";
import { loadInstalledApps } from "../../../lib/app-loader";
import { setWebAssetsModeForTests } from "../../../lib/web-runtime/web-assets";
import { CardGuestGallery, SHOW_PUBLIC_CARD_ART } from "../CardGuestGallery";

vi.mock("../../../lib/app-loader", () => ({ loadInstalledApps: vi.fn() }));
const openStoreSurface = vi.fn();
vi.mock("../../../lib/app-store-adapter", async (original) => ({
	...(await original<typeof import("../../../lib/app-store-adapter")>()),
	getPlatformAppStoreAdapter: () => ({ openStoreSurface }),
}));

beforeEach(() => {
	localStorage.clear();
	setWebAssetsModeForTests(true);
	vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
	vi.spyOn(appRegistry, "get").mockReturnValue(undefined);
});
afterEach(() => {
	cleanup();
	setWebAssetsModeForTests(null);
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

it("keeps public art in the shell without loading hosted code or opening a store tab on HTTP", async () => {
	vi.stubGlobal("isSecureContext", false);
	const proto = HTMLDialogElement.prototype;
	const show = proto.showModal;
	const close = proto.close;
	proto.showModal = function () { this.open = true; };
	proto.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
	try {
		render(<CardGuestGallery />);
		await act(async () => { await toggleWebCharacterCard(); });
		expect(screen.getByRole("dialog")).toHaveTextContent("HTTPS");
		expect(screen.getByTestId("browse-avatar")).toBeVisible();
		expect(screen.getByTestId("browse-theme")).toBeVisible();
		expect(loadInstalledApps).not.toHaveBeenCalled();
		expect(openStoreSurface).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("dialog").querySelector("header button")!);
		expect(screen.queryByRole("dialog")).toBeNull();
	} finally {
		proto.showModal = show;
		proto.close = close;
	}
});

it("retains the hosted loader on a trusted origin", async () => {
	vi.stubGlobal("isSecureContext", true);
	const onGallery = vi.fn();
	window.addEventListener(SHOW_PUBLIC_CARD_ART, onGallery);
	try {
		await toggleWebCharacterCard();
		expect(loadInstalledApps).toHaveBeenCalledOnce();
		expect(onGallery).not.toHaveBeenCalled();
	} finally {
		window.removeEventListener(SHOW_PUBLIC_CARD_ART, onGallery);
	}
});

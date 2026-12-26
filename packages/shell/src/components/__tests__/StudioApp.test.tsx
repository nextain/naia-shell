// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	STUDIO_EMBEDDED_APPLY_NVA_EVENT,
	STUDIO_EMBEDDED_EXPORT_NCT_EVENT,
} from "../../lib/studio-embedded-apply";
import { StudioApp } from "../StudioApp";

describe("StudioApp (land.naia.studio native built-in wrapper)", () => {
	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("renders sandboxed studio iframe and semantic <output> status banner", () => {
		render(<StudioApp environment="development" locale="ko" />);

		const iframe = screen.getByTitle("Avatars & Themes") as HTMLIFrameElement;
		expect(iframe.src).toBe("https://dev.naia.land/ko/studio?embed=shell");
		expect(iframe.getAttribute("sandbox")).toContain("allow-scripts");
		expect(iframe.getAttribute("sandbox")).toContain("allow-same-origin");

		const status = screen.getByRole("status");
		expect(status.tagName).toBe("OUTPUT");
	});

	it("derives studio environment from window.location.origin when environment prop is omitted", () => {
		render(<StudioApp locale="ko" />);

		const iframe = screen.getByTitle("Avatars & Themes") as HTMLIFrameElement;
		expect(iframe.src).toBe("https://dev.naia.land/ko/studio?embed=shell");
	});

	it("applies explicit inline flex layout styles to section, header, and iframe without relying on Tailwind", () => {
		render(<StudioApp environment="development" locale="ko" />);

		const section = screen.getByTestId("naia-studio-app");
		expect(section.style.display).toBe("flex");
		expect(section.style.flexDirection).toBe("column");
		expect(section.style.width).toBe("100%");
		expect(section.style.height).toBe("100%");
		expect(section.style.minHeight).toMatch(/^0(px)?$/);
		expect(section.style.overflow).toBe("hidden");

		const header = section.querySelector("header");
		expect(header).not.toBeNull();
		expect(header?.style.flexShrink).toBe("0");
		expect(header?.style.display).toBe("flex");
		expect(header?.style.alignItems).toBe("center");
		expect(header?.style.justifyContent).toBe("space-between");
		expect(header?.style.gap).toBe("12px");
		expect(header?.style.padding).toBe("8px 16px");

		const iframe = screen.getByTitle("Avatars & Themes") as HTMLIFrameElement;
		expect(iframe.style.display).toBe("block");
		expect(iframe.style.width).toBe("100%");
		expect(iframe.style.height).toBe("100%");
		expect(iframe.style.flex).toBe("1 1 auto");
		expect(iframe.style.minHeight).toMatch(/^0(px)?$/);
		expect(iframe.style.borderWidth).toMatch(/^0(px)?$/);
		expect(iframe.hasAttribute("credentialless")).toBe(false);
	});

	it("ignores postMessage events from untrusted origins", async () => {
		const enqueueDesktopRequest = vi.fn();
		const onApplied = vi.fn();

		render(
			<StudioApp
				environment="development"
				applyDeps={{ isWeb: false, enqueueDesktopRequest }}
				onApplied={onApplied}
			/>,
		);

		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "https://evil.example",
				data: {
					type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
					avatarId: "avatar-evil",
					requestId: "req-evil",
				},
			}),
		);

		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(enqueueDesktopRequest).not.toHaveBeenCalled();
		expect(onApplied).not.toHaveBeenCalled();
	});

	it("handles naia-studio:apply-nva from allowed origin and updates <output> banner", async () => {
		const enqueueDesktopRequest = vi.fn();
		const onApplied = vi.fn();

		render(
			<StudioApp
				environment="development"
				applyDeps={{ isWeb: false, enqueueDesktopRequest }}
				onApplied={onApplied}
			/>,
		);

		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "https://dev.naia.land",
				data: {
					type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
					avatarId: "avatar-42",
					requestId: "req-42",
					displayName: "Naia Studio Avatar",
				},
			}),
		);

		await waitFor(() => {
			expect(enqueueDesktopRequest).toHaveBeenCalledWith({
				requestId: "req-42",
				avatarId: "avatar-42",
				environment: "development",
			});
		});

		expect(onApplied).toHaveBeenCalledWith(
			expect.objectContaining({ ok: true, runtime: "desktop" }),
		);
		expect(screen.getByRole("status").textContent).toContain(
			"Naia Studio Avatar",
		);
	});

	it("acknowledges reserved naia-studio:export-nct event from allowed origin", async () => {
		const onExportNctRequested = vi.fn();

		render(
			<StudioApp
				environment="production"
				onExportNctRequested={onExportNctRequested}
			/>,
		);

		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "https://www.naia.land",
				data: {
					type: STUDIO_EMBEDDED_EXPORT_NCT_EVENT,
					bundleId: "bundle-nct-1",
					displayName: "Starter NCT",
				},
			}),
		);

		await waitFor(() => {
			expect(onExportNctRequested).toHaveBeenCalledWith({
				type: STUDIO_EMBEDDED_EXPORT_NCT_EVENT,
				bundleId: "bundle-nct-1",
				displayName: "Starter NCT",
			});
		});
		expect(screen.getByRole("status").textContent).toContain("Starter NCT");
	});

	it("completes in-flight web apply and invokes latest onApplied even after parent re-renders with new inline callbacks", async () => {
		const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02]);
		let resolveFetch!: (response: Response) => void;
		const fetchImpl = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				}),
		) as unknown as typeof fetch;
		const writeOpfsNva = vi.fn(async () => {});
		const bindWebAvatar = vi.fn(async () => {});
		const cb1 = vi.fn();
		const cb2 = vi.fn();

		const { rerender } = render(
			<StudioApp
				environment="development"
				applyDeps={{ isWeb: true, fetchImpl, writeOpfsNva, bindWebAvatar }}
				onApplied={cb1}
			/>,
		);

		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "https://dev.naia.land",
				data: {
					type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
					avatarId: "avatar-rerender",
					requestId: "req-rerender",
					downloadUrl:
						"https://dev.naia.land/api/studio/avatars/avatar-rerender.nva",
					displayName: "Rerender Avatar",
				},
			}),
		);

		await waitFor(() => {
			expect(screen.getByRole("status").getAttribute("data-tone")).toBe(
				"working",
			);
		});

		// Parent re-renders with fresh inline applyDeps and onApplied while download is in flight
		rerender(
			<StudioApp
				environment="development"
				applyDeps={{ isWeb: true, fetchImpl, writeOpfsNva, bindWebAvatar }}
				onApplied={cb2}
			/>,
		);

		resolveFetch(
			new Response(zipBytes as BodyInit, {
				status: 200,
				headers: { "Content-Length": String(zipBytes.byteLength) },
			}),
		);

		await waitFor(() => {
			expect(screen.getByRole("status").getAttribute("data-tone")).toBe(
				"success",
			);
		});
		expect(writeOpfsNva).toHaveBeenCalledTimes(1);
		expect(bindWebAvatar).toHaveBeenCalledTimes(1);
		expect(cb1).not.toHaveBeenCalled();
		expect(cb2).toHaveBeenCalledTimes(1);
		expect(cb2).toHaveBeenCalledWith(
			expect.objectContaining({
				ok: true,
				runtime: "web",
				modelName: "avatar-rerender.nva",
			}),
		);
	});

	it("mounts StudioVoiceRefPanel when toggled from the studio header (Finding 2)", () => {
		render(<StudioApp environment="development" locale="ko" />);

		expect(screen.queryByTestId("studio-voice-ref-panel")).toBeNull();
		const toggleBtn = screen.getByTestId("studio-voice-ref-toggle");
		fireEvent.click(toggleBtn);
		expect(screen.getByTestId("studio-voice-ref-panel")).toBeTruthy();
		fireEvent.click(toggleBtn);
		expect(screen.queryByTestId("studio-voice-ref-panel")).toBeNull();
	});

	it("applies scrollable drawer container styles with boxSizing and bottom padding headroom when voice panel is open", () => {
		render(<StudioApp environment="development" locale="ko" />);

		fireEvent.click(screen.getByTestId("studio-voice-ref-toggle"));

		const drawer = screen.getByTestId("studio-voice-ref-drawer");
		expect(drawer.style.overflowY).toBe("auto");
		expect(drawer.style.boxSizing).toBe("border-box");
		expect(
			Number.parseFloat(drawer.style.paddingBottom),
		).toBeGreaterThanOrEqual(20);
		expect(Number.parseFloat(drawer.style.maxHeight)).toBeGreaterThanOrEqual(
			55,
		);
		expect(drawer.textContent).not.toContain("`");
	});

	it("does not render a duplicate avatar-theme title inside the app header toolbar", () => {
		render(<StudioApp environment="development" locale="ko" />);

		const section = screen.getByTestId("naia-studio-app");
		const header = section.querySelector("header");
		expect(header).not.toBeNull();
		expect(header?.querySelector("h1")).toBeNull();
		expect(
			screen.queryByRole("heading", { name: /아바타 & 테마|나이아 스튜디오/ }),
		).toBeNull();
		expect(header?.textContent).not.toContain("🎬");

		const toggleBtn = screen.getByTestId("studio-voice-ref-toggle");
		const status = screen.getByTestId("studio-app-status");
		expect(header?.contains(toggleBtn)).toBe(true);
		expect(header?.contains(status)).toBe(true);
	});
});

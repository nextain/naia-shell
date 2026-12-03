// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

		const iframe = screen.getByTitle("Naia Studio") as HTMLIFrameElement;
		expect(iframe.src).toBe("https://dev.naia.land/ko/studio?embed=shell");
		expect(iframe.getAttribute("sandbox")).toContain("allow-scripts");
		expect(iframe.getAttribute("sandbox")).toContain("allow-same-origin");

		const status = screen.getByRole("status");
		expect(status.tagName).toBe("OUTPUT");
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
});

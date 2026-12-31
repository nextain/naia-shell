// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { loadConfig } from "../../../lib/config";
import {
	resetWebAdkStatusForTests,
	setWebAdkStatus,
} from "../../../lib/web-runtime/web-adk-status";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../../../lib/web-runtime/web-auth";
import { useAvatarStore } from "../../../stores/avatar";
import Discover from "../Discover";
import { localMotions, MotionPreview } from "../MotionPreview";
afterEach(() => {
	cleanup();
	localStorage.clear();
	resetWebAdkStatusForTests();
	useAvatarStore.getState().setBackgroundVideoUrl("");
	useAvatarStore.getState().setBackgroundMediaType("");
	vi.unstubAllGlobals();
});
it("keeps a selected background unchanged until a decoded video is applied", async () => {
	vi.stubGlobal("isSecureContext", false);
	const all = localMotions();
	expect(all).toHaveLength(4);
	expect(all.every((item) => item.localFile?.endsWith(".mp4"))).toBe(true);
	const saved = vi.fn().mockResolvedValue(undefined);
	const back = vi.fn();
	render(
		<MotionPreview
			item={all[1]}
			intent={{ kind: "backdrop", onBundled: saved }}
			onReturn={back}
		/>,
	);
	const apply = screen.getByTestId("motion-apply") as HTMLButtonElement;
	expect(apply.disabled).toBe(true);
	fireEvent.loadedData(screen.getByTestId("motion-preview"));
	expect(saved).not.toHaveBeenCalled();
	fireEvent.click(apply);
	await waitFor(() => expect(back).toHaveBeenCalledOnce());
	expect(saved).toHaveBeenCalledWith("naia-starlight-lake-live.mp4");
});
it("allows a public preview on HTTP but does not offer a save that needs secure storage", () => {
	vi.stubGlobal("isSecureContext", false);
	const onImport = vi.fn();
	const item = {
		kind: "backdrop",
		id: "shw_abc",
		title: "Lake",
		description: "",
		motion: "/api/showcase/shw_abc/backdrop/media",
	} as const;
	render(<MotionPreview item={item} intent={{ kind: "backdrop", onImport }} />);
	fireEvent.loadedData(screen.getByTestId("motion-preview"));
	expect(screen.getByRole("status")).toHaveTextContent("HTTPS");
	expect(screen.queryByTestId("motion-apply")).toBeNull();
	expect(onImport).not.toHaveBeenCalled();
});
it("blocks a broken public video without attempting an import", () => {
	const save = vi.fn();
	render(
		<MotionPreview
			item={localMotions()[0]}
			intent={{ kind: "backdrop", onBundled: save }}
		/>,
	);
	fireEvent.error(screen.getByTestId("motion-preview"));
	expect(screen.getByRole("alert")).toBeTruthy();
	expect(screen.queryByTestId("motion-apply")).toBeNull();
	expect(save).not.toHaveBeenCalled();
});
it("keeps the preview open and allows retry when saving fails", async () => {
	const save = vi
		.fn()
		.mockRejectedValueOnce(new Error())
		.mockResolvedValue(undefined);
	const back = vi.fn();
	render(
		<MotionPreview
			item={localMotions()[0]}
			intent={{ kind: "backdrop", onBundled: save }}
			onReturn={back}
		/>,
	);
	fireEvent.loadedData(screen.getByTestId("motion-preview"));
	fireEvent.click(screen.getByTestId("motion-apply"));
	expect(await screen.findByRole("alert")).toBeTruthy();
	expect(back).not.toHaveBeenCalled();
	fireEvent.click(screen.getByTestId("motion-apply"));
	await waitFor(() => expect(back).toHaveBeenCalledOnce());
});
it("imports an explicitly requested public media stream with no content length", async () => {
	const item = {
		kind: "backdrop",
		id: "shw_abc",
		title: "Lake",
		description: "",
		motion: "/api/showcase/shw_abc/backdrop/media",
	} as const;
	const onImport = vi.fn().mockResolvedValue(undefined);
	const get = vi
		.fn()
		.mockResolvedValue(
			new Response(new Uint8Array([1, 2, 3]), {
				headers: { "content-type": "video/mp4" },
			}),
		);
	vi.stubGlobal("fetch", get);
	render(<MotionPreview item={item} intent={{ kind: "backdrop", onImport }} />);
	fireEvent.loadedData(screen.getByTestId("motion-preview"));
	expect(get).not.toHaveBeenCalled();
	fireEvent.click(screen.getByTestId("motion-apply"));
	await waitFor(() => expect(onImport).toHaveBeenCalledOnce());
	expect(onImport.mock.calls[0][0]).toMatchObject({
		name: "shw_abc.mp4",
		type: "video/mp4",
		size: 3,
	});
	expect(get).toHaveBeenCalledWith(
		item.motion,
		expect.objectContaining({ credentials: "omit", redirect: "error" }),
	);
});

it("renders MotionPreview and applies official backdrop in Discover drawer mode", async () => {
	vi.stubGlobal("isSecureContext", true);
	setWebAdkStatus({ phase: "ready" });
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue(
			new Response(
				JSON.stringify({
					items: [
						{
							kind: "backdrop",
							id: "official-night-lounge-backdrop",
							title: "별빛 호수",
							isOfficial: true,
							visibility: "public",
						},
					],
				}),
				{ headers: { "content-type": "application/json" } },
			),
		),
	);
	const onConfigChanged = vi.fn();
	window.addEventListener("naia-config-changed", onConfigChanged);
	try {
		render(<Discover />);
		const tile = await screen.findByRole("button", { name: /별빛 호수/ });
		fireEvent.click(tile);
		const video = await screen.findByTestId("motion-preview");
		expect(video.getAttribute("src")).toBe("/backgrounds/naia-starlight-lake-live.mp4");
		fireEvent.loadedData(video);
		const applyBtn = screen.getByTestId("motion-apply");
		fireEvent.click(applyBtn);
		await waitFor(() => {
			expect(loadConfig()?.backgroundVideo).toBe("naia-starlight-lake-live.mp4");
		});
		expect(useAvatarStore.getState().backgroundVideoUrl).toBe(
			"/backgrounds/naia-starlight-lake-live.mp4",
		);
		expect(onConfigChanged).toHaveBeenCalled();
	} finally {
		window.removeEventListener("naia-config-changed", onConfigChanged);
	}
});

it("applies official realistic Jina and Minho avatars in Discover drawer mode", async () => {
	vi.stubGlobal("isSecureContext", true);
	setWebAdkStatus({ phase: "ready" });
	localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "naia_test_key_1234567890");
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue(
			new Response(
				JSON.stringify({
					items: [
						{
							kind: "avatar",
							id: "official-jina-original-avatar",
							title: "지나 실사 비서 아바타",
							isOfficial: true,
							visibility: "public",
						},
						{
							kind: "avatar",
							id: "official-minho-original-avatar",
							title: "민호 실사 매니저 아바타",
							isOfficial: true,
							visibility: "public",
						},
					],
				}),
				{ headers: { "content-type": "application/json" } },
			),
		),
	);
	render(<Discover />);
	const minhoTile = await screen.findByRole("button", { name: /민호 실사 매니저 아바타/ });
	fireEvent.click(minhoTile);
	const applyBtn = screen.getByRole("button", { name: /아바타|Apply/i });
	fireEvent.click(applyBtn);
	await waitFor(() => {
		expect(loadConfig()?.nvaModel).toBe("minho");
	});
});

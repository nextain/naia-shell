// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setWebChatEngine } from "../../lib/web-runtime/web-engine-select";
import { WebChatEngineSelect } from "../WebChatEngineSelect";

afterEach(() => {
	cleanup();
	localStorage.clear();
});

describe("WebChatEngineSelect", () => {
	it("shows direct chat when nothing is stored and syncs on mount", () => {
		const sync = vi.fn();
		render(<WebChatEngineSelect syncEngine={sync} />);
		const select = screen.getByTestId("web-chat-engine-select");
		expect((select as HTMLSelectElement).value).toBe("direct");
		expect(sync).toHaveBeenCalledTimes(1);
	});

	it("reflects the stored vivari choice", () => {
		setWebChatEngine("vivari-codex");
		render(<WebChatEngineSelect syncEngine={() => {}} />);
		expect(
			(screen.getByTestId("web-chat-engine-select") as HTMLSelectElement).value,
		).toBe("vivari-codex");
	});

	it("selects the vivari engine through the injected selector", async () => {
		const selectEngine = vi.fn(async () => "ready" as const);
		render(
			<WebChatEngineSelect
				syncEngine={() => {}}
				readEngine={() => "direct"}
				selectEngine={selectEngine}
			/>,
		);
		fireEvent.change(screen.getByTestId("web-chat-engine-select"), {
			target: { value: "vivari-codex" },
		});
		await waitFor(() =>
			expect(selectEngine).toHaveBeenCalledWith("vivari-codex"),
		);
		expect(screen.queryByTestId("web-chat-engine-notice")).toBeNull();
	});

	it("shows a notice when the build assets are unavailable", async () => {
		const selectEngine = vi.fn(async () => "unavailable" as const);
		render(
			<WebChatEngineSelect
				syncEngine={() => {}}
				readEngine={() => "direct"}
				selectEngine={selectEngine}
			/>,
		);
		fireEvent.change(screen.getByTestId("web-chat-engine-select"), {
			target: { value: "vivari-codex" },
		});
		await waitFor(() =>
			expect(screen.getByTestId("web-chat-engine-notice")).not.toBeNull(),
		);
	});
});

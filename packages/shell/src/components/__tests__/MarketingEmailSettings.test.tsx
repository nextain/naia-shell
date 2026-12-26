// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MarketingEmailSettings } from "../MarketingEmailSettings";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup(email: boolean) {
	const fetcher = vi.fn().mockResolvedValueOnce(Response.json({
		email, title: "Email offers", description: "Receive updates", notice: "Optional",
		withdrawTitle: "Stop emails?", withdrawDescription: "Check the benefits before withdrawing.",
		withdraw: "Withdraw", cancel: "Cancel", saved: "Saved", failed: "Save failed",
	}));
	vi.stubGlobal("fetch", fetcher);
	render(<MarketingEmailSettings locale="en" />);
	return fetcher;
}

it("uses the account value and waits for explicit confirmation before withdrawing", async () => {
	const fetcher = setup(true);
	const checkbox = await screen.findByRole("checkbox", { name: "Email offers" });
	expect(checkbox).toBeChecked();
	fireEvent.click(checkbox);
	fireEvent.click(screen.getByText("Cancel"));
	expect(fetcher).toHaveBeenCalledTimes(1);
	expect(checkbox).toBeChecked();
	fetcher.mockResolvedValueOnce(Response.json({ ok: true, marketing_email: false }));
	fireEvent.click(checkbox);
	fireEvent.click(screen.getByText("Withdraw"));
	await screen.findByText("Saved");
	expect(checkbox).not.toBeChecked();
	expect(fetcher).toHaveBeenLastCalledWith("/api/consent/marketing", expect.objectContaining({
		method: "POST", body: JSON.stringify({ email: false, source: "settings" }),
	}));
});

it("keeps the switch off if consent was not saved", async () => {
	const fetcher = setup(false);
	const box = await screen.findByRole("checkbox");
	fetcher.mockResolvedValueOnce(Response.json({ ok: false }, { status: 503 }));
	fireEvent.click(box);
	await screen.findByText("Save failed");
	expect(box).not.toBeChecked();
});

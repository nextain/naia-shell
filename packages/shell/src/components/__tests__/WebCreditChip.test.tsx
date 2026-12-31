// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	webMode: true,
	kiosk: false,
	key: "naia_key" as string | undefined,
	fetchBalance: vi.fn(),
	setActiveApp: vi.fn(),
	paymentHidden: false,
	recoverWebAuthOn401: vi.fn(async () => false),
}));

vi.mock("../../lib/web-runtime/web-assets", () => ({
	isWebMode: () => mocks.webMode,
	resolveWebPublicAssetUrl: (path: string) => "/" + path,
}));
vi.mock("../../lib/web-runtime/web-auth", () => ({
	recoverWebAuthOn401: () => mocks.recoverWebAuthOn401(),
}));
vi.mock("../../lib/kiosk-demo/flag", () => ({
	isKioskDemo: () => mocks.kiosk,
}));
vi.mock("../../lib/config", () => ({
	LAB_GATEWAY_URL: "https://gw.test",
	NAIA_WEB_BASE_URL: "https://naia.land",
	getNaiaKeySecure: async () => mocks.key,
}));
vi.mock("../../lib/distribution", () => ({
	usePaymentLinksHidden: () => mocks.paymentHidden,
}));
vi.mock("../../lib/i18n", () => ({
	getLocale: () => "ko",
	t: (k: string) => k,
}));
vi.mock("../../lib/lab-balance", async (orig) => ({
	...(await orig<typeof import("../../lib/lab-balance")>()),
	fetchLabBalancePayload: (...a: unknown[]) => mocks.fetchBalance(...a),
}));
vi.mock("../../stores/app", () => ({
	useAppStore: (
		sel: (s: { setActiveApp: typeof mocks.setActiveApp }) => unknown,
	) => sel({ setActiveApp: mocks.setActiveApp }),
}));

import { WebCreditChip, webCreditLevel } from "../WebCreditChip";

describe("webCreditLevel", () => {
	it("maps balance to SP-00 colors", () => {
		expect(webCreditLevel(200)).toBe("ok");
		expect(webCreditLevel(50)).toBe("ok");
		expect(webCreditLevel(49.9)).toBe("low");
		expect(webCreditLevel(0)).toBe("empty");
		expect(webCreditLevel(-1)).toBe("empty");
	});
});

describe("WebCreditChip", () => {
	beforeEach(() => {
		mocks.webMode = true;
		mocks.kiosk = false;
		mocks.key = "naia_key";
		mocks.fetchBalance.mockReset();
		mocks.setActiveApp.mockReset();
		mocks.recoverWebAuthOn401.mockReset();
		mocks.recoverWebAuthOn401.mockResolvedValue(false);
		mocks.paymentHidden = false;
		vi.spyOn(window, "open").mockImplementation(() => null);
	});
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("shows the balance and opens naia.land dashboard directly on click without opening a popover", async () => {
		mocks.fetchBalance.mockResolvedValue({ credits: 200 });
		const { container } = render(<WebCreditChip />);
		const chip = await screen.findByRole("button", { name: /webCredit.title/ });
		expect(chip.className).toContain("web-credit__chip--ok");
		expect(chip).not.toHaveAttribute("aria-expanded");
		expect(mocks.fetchBalance).toHaveBeenCalledWith(
			"https://gw.test",
			"naia_key",
			expect.anything(),
		);

		fireEvent.click(chip);
		expect(window.open).toHaveBeenCalledTimes(1);
		expect(window.open).toHaveBeenCalledWith(
			"https://naia.land/ko/dashboard",
			"_blank",
			"noopener,noreferrer",
		);
		expect(container.querySelector(".web-credit__popover")).toBeNull();
		expect(screen.queryByRole("link", { name: "webCredit.usage" })).toBeNull();
		expect(screen.queryByRole("button", { name: "cost.labCharge" })).toBeNull();
	});

	it("R42 shows grouped credit amounts in the accessible chip", async () => {
		mocks.fetchBalance.mockResolvedValue({ credits: 1234 });
		render(<WebCreditChip />);
		const chip = await screen.findByRole("button", { name: /1,234 Cr/ });
		expect(chip).toHaveTextContent("1,234 Cr");
	});

	it("marks a low balance orange", async () => {
		mocks.fetchBalance.mockResolvedValue({ credits: 12 });
		render(<WebCreditChip />);
		const chip = await screen.findByRole("button", { name: /webCredit.title/ });
		expect(chip.className).toContain("web-credit__chip--low");
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("shows the zero-credit card and hides it on close", async () => {
		mocks.fetchBalance.mockResolvedValue({ credits: 0 });
		render(<WebCreditChip />);
		const card = await screen.findByRole("alert");
		expect(screen.getByRole("button", { name: /0 Cr/ })).toBeInTheDocument();
		expect(card.textContent).toContain("webCredit.emptyTitle");
		fireEvent.click(screen.getByText("webCredit.dismiss"));
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("re-reads the balance when the tab regains focus", async () => {
		mocks.fetchBalance
			.mockResolvedValueOnce({ credits: 0 })
			.mockResolvedValue({ credits: 500 });
		render(<WebCreditChip />);
		await screen.findByRole("alert");
		window.dispatchEvent(new Event("focus"));
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		expect(
			screen.getByRole("button", { name: /webCredit.title/ }).className,
		).toContain("--ok");
	});

	it("renders nothing without a login key, outside web mode, or in the kiosk demo", async () => {
		mocks.key = undefined;
		const { container, unmount } = render(<WebCreditChip />);
		await new Promise((r) => setTimeout(r, 0));
		expect(container.innerHTML).toBe("");
		unmount();

		mocks.key = "naia_key";
		mocks.webMode = false;
		mocks.fetchBalance.mockResolvedValue({ credits: 10 });
		const desktop = render(<WebCreditChip />);
		await new Promise((r) => setTimeout(r, 0));
		expect(desktop.container.innerHTML).toBe("");
		desktop.unmount();

		mocks.webMode = true;
		mocks.kiosk = true;
		const kiosk = render(<WebCreditChip />);
		await new Promise((r) => setTimeout(r, 0));
		expect(kiosk.container.innerHTML).toBe("");
		expect(mocks.fetchBalance).not.toHaveBeenCalled();
	});

	it("opens the naia.land dashboard in a new tab on every chip click", async () => {
		mocks.fetchBalance.mockResolvedValue({ credits: 200 });
		render(<WebCreditChip />);
		const chip = await screen.findByRole("button", { name: /webCredit.title/ });
		fireEvent.click(chip);
		fireEvent.click(chip);
		expect(window.open).toHaveBeenCalledTimes(2);
		expect(window.open).toHaveBeenNthCalledWith(
			1,
			"https://naia.land/ko/dashboard",
			"_blank",
			"noopener,noreferrer",
		);
		expect(window.open).toHaveBeenNthCalledWith(
			2,
			"https://naia.land/ko/dashboard",
			"_blank",
			"noopener,noreferrer",
		);
	});

	it("chip is a keyboard-focusable native button on the same activation path", async () => {
		mocks.fetchBalance.mockResolvedValue({ credits: 200 });
		render(<WebCreditChip />);
		const chip = await screen.findByRole("button", { name: /webCredit.title/ });
		expect(chip.tagName).toBe("BUTTON");
		expect(chip).not.toHaveAttribute("tabindex", "-1");
		(chip as HTMLElement).focus();
		expect(document.activeElement).toBe(chip);
		fireEvent.click(chip);
		expect(window.open).toHaveBeenCalledWith(
			"https://naia.land/ko/dashboard",
			"_blank",
			"noopener,noreferrer",
		);
	});

	it("still opens dashboard from the chip when payment links are hidden", async () => {
		mocks.paymentHidden = true;
		mocks.fetchBalance.mockResolvedValue({ credits: 200 });
		render(<WebCreditChip />);
		const chip = await screen.findByRole("button", { name: /webCredit.title/ });
		fireEvent.click(chip);
		expect(window.open).toHaveBeenCalledTimes(1);
		expect(window.open).toHaveBeenCalledWith(
			"https://naia.land/ko/dashboard",
			"_blank",
			"noopener,noreferrer",
		);
		expect(screen.queryByText("cost.labCharge")).toBeNull();
	});

	it("opens dashboard from the chip at a low balance too", async () => {
		mocks.fetchBalance.mockResolvedValue({ credits: 12 });
		render(<WebCreditChip />);
		const chip = await screen.findByRole("button", { name: /webCredit.title/ });
		expect(chip.className).toContain("web-credit__chip--low");
		fireEvent.click(chip);
		expect(window.open).toHaveBeenCalledTimes(1);
		expect(window.open).toHaveBeenCalledWith(
			"https://naia.land/ko/dashboard",
			"_blank",
			"noopener,noreferrer",
		);
	});

	it("opens dashboard, not billing or popover, from the chip at zero balance while keeping the zero-credit alert", async () => {
		mocks.fetchBalance.mockResolvedValue({ credits: 0 });
		const { container } = render(<WebCreditChip />);
		const chip = await screen.findByRole("button", { name: /0 Cr/ });
		fireEvent.click(chip);
		expect(window.open).toHaveBeenCalledTimes(1);
		expect(window.open).toHaveBeenCalledWith(
			"https://naia.land/ko/dashboard",
			"_blank",
			"noopener,noreferrer",
		);
		expect(window.open).not.toHaveBeenCalledWith(
			expect.stringContaining("/billing"),
			expect.anything(),
			expect.anything(),
		);
		expect(container.querySelector(".web-credit__popover")).toBeNull();
		// The zero-credit card with local-continue stays on screen.
		const panel = screen.getByRole("region", { name: "webCredit.title" });
		const notice = within(panel).getByRole("alert");
		expect(notice).toHaveTextContent("webCredit.emptyTitle");
		expect(screen.getAllByRole("button", { name: "cost.labCharge" })).toHaveLength(1);
		fireEvent.click(within(panel).getByRole("button", { name: "webCredit.dismiss" }));
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("ignores stale 401 recovery failure when a newer refresh already succeeded", async () => {
		let resolveRecovery!: (ok: boolean) => void;
		mocks.recoverWebAuthOn401.mockImplementationOnce(
			() =>
				new Promise<boolean>((resolve) => {
					resolveRecovery = resolve;
				}),
		);
		const unauthorizedErr = Object.assign(new Error("401"), { status: 401 });
		mocks.fetchBalance
			.mockRejectedValueOnce(unauthorizedErr)
			.mockResolvedValueOnce({ credits: 250 });

		render(<WebCreditChip />);

		await waitFor(() => {
			expect(mocks.recoverWebAuthOn401).toHaveBeenCalledTimes(1);
		});

		// Trigger a newer refresh while the first 401 recovery is still in-flight
		window.dispatchEvent(new Event("focus"));
		const chip = await screen.findByRole("button", { name: /250 Cr/ });
		expect(chip).toBeInTheDocument();

		// Now the stale 401 recovery resolves false — it must NOT wipe the newer 250 Cr balance
		resolveRecovery(false);
		await new Promise((r) => setTimeout(r, 20));
		expect(
			screen.getByRole("button", { name: /250 Cr/ }),
		).toBeInTheDocument();
	});

	it("shows a -Cr deduction indicator when balance drops after requestWebCreditRefresh()", async () => {
		const { requestWebCreditRefresh } = await import("../../lib/lab-balance");
		mocks.fetchBalance
			.mockResolvedValueOnce({ credits: 200 })
			.mockResolvedValueOnce({ credits: 197.5 });

		render(<WebCreditChip />);
		expect(await screen.findByRole("button", { name: /200 Cr/ })).toBeInTheDocument();

		requestWebCreditRefresh();
		await waitFor(
			() => {
				expect(screen.getByRole("button", { name: /197\.5 Cr/ })).toBeInTheDocument();
			},
			{ timeout: 1500 },
		);
		const delta = screen.getByTestId("web-credit-delta");
		expect(delta).toHaveTextContent("-2.5 Cr");
	});
});

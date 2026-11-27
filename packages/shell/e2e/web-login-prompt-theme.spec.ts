import { writeFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { waitWebWorkspaceReady } from "./helpers/web-bgm";

test.skip(
	process.env.NAIA_E2E_WEB !== "1" || process.env.VITE_NAIA_WEB_LLM !== "fake",
	"requires a web-mode server with the fake browser engine",
);
test.use({ serviceWorkers: "block" });

const viewports = [
	{ width: 320, height: 568 },
	{ width: 390, height: 844 },
	{ width: 1280, height: 720 },
];

async function openWebShell(
	page: Page,
	baseURL: string | undefined,
	withGpu: boolean,
) {
	const base = new URL(baseURL ?? "");
	expect(base.protocol).toBe("http:");
	expect(["127.0.0.1", "localhost", "[::1]"]).toContain(base.hostname);
	await page.route("**/*", (route) =>
		new URL(route.request().url()).origin === base.origin
			? route.continue()
			: route.abort(),
	);
	await page.route("**/web-adk/*.json", async (route) => {
		const response = await route.fetch();
		const bundle = await response.json();
		const agents = bundle.files.find(
			(file: { path: string }) => file.path === "AGENTS.md",
		);
		if (!agents) throw new Error("workspace bundle lacks AGENTS.md");
		await route.fulfill({ json: { ...bundle, files: [agents], dirs: [] } });
	});
	await page.addInitScript((gpu) => {
		Object.defineProperty(navigator, "gpu", {
			get: () =>
				gpu
					? {
							requestAdapter: async () => ({
								features: new Set(["shader-f16"]),
							}),
						}
					: undefined,
		});
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "webllm",
				model: "Qwen3-4B-q4f32_1-MLC",
				ttsEnabled: false,
				locale: "ko",
			}),
		);
	}, withGpu);
	await page.goto("/app/");
	await page.getByTestId("web-workspace-start-default").click();
	await waitWebWorkspaceReady(page);
}

async function openSettings(page: Page) {
	const menu = page.getByRole("button", { name: "Menu", exact: true });
	const mobile = await menu.isVisible();
	if (mobile) {
		await menu.click();
		await page
			.locator(".web-mobile-menu-list")
			.getByRole("button", { name: /설정/ })
			.click();
	} else {
		await page.getByRole("button", { name: "설정", exact: true }).click();
	}
}

async function useSystemTheme(page: Page, mobile: boolean) {
	await openSettings(page);
	await page.getByRole("button", { name: "일반", exact: true }).click();
	await page.getByTitle("System", { exact: true }).click();
	await page
		.getByRole("button", { name: mobile ? "Close" : "설정 닫기", exact: true })
		.click();
}

async function openAccountPrompt(page: Page) {
	const menu = page.getByRole("button", { name: "Menu", exact: true });
	if (await menu.isVisible()) {
		await menu.click();
		await page.getByTestId("web-mobile-login-btn").click();
	} else {
		await page.getByTestId("web-login-free-credits-btn").click();
	}
	const card = await expectLoginPrompt(page);
	await expect(card).toContainText("Google 또는 Discord 계정으로");
	return card;
}

async function expectLoginPrompt(page: Page) {
	const card = page.getByTestId("web-login-prompt-card");
	await expect(card).toBeVisible();
	await expect(card).toHaveAttribute("role", "dialog");
	await expect(card).toHaveAttribute(
		"aria-labelledby",
		"web-login-prompt-title",
	);
	await expect(card.locator("h2")).toHaveText("로그인하고 무료 200 Cr 받기");
	await page.mouse.move(1, 1);
	return card;
}

async function readStyles(card: Locator) {
	return card.evaluate((element) => {
		const reference = document.createElement("div");
		reference.className = "sync-dialog-card";
		reference.style.display = "none";
		element.before(reference);
		const common = getComputedStyle(reference);
		const style = getComputedStyle(element);
		const buttons = Array.from(element.querySelectorAll("button"), (button) => {
			const css = getComputedStyle(button);
			return {
				background: css.backgroundColor,
				image: css.backgroundImage,
				color: css.color,
				border: css.borderTopColor,
			};
		});
		const fromToken = (value: string) => {
			reference.style.color = value;
			return common.color;
		};
		const badge = getComputedStyle(element.firstElementChild!);
		const credit = getComputedStyle(
			element.querySelector("[data-testid=web-login-prompt-credit-hint]")!,
		);
		const [reason, body] = Array.from(
			element.querySelectorAll("p"),
			(p) => getComputedStyle(p).color,
		);
		const result = {
			card: {
				background: style.backgroundColor,
				shadow: style.boxShadow,
				border: style.borderTopColor,
			},
			badge: { background: badge.backgroundColor, color: badge.color },
			title: getComputedStyle(element.querySelector("h2")!).color,
			reason,
			body,
			credit: {
				background: credit.backgroundColor,
				color: credit.color,
				border: credit.borderTopColor,
			},
			buttons,
			shell: {
				card: common.backgroundColor,
				shadow: common.boxShadow,
				border: fromToken("var(--border-color)"),
				text: fromToken("var(--text-primary)"),
				secondary: fromToken(
					"color-mix(in srgb, var(--text-primary), var(--text-secondary))",
				),
				surface: fromToken("var(--bg-surface)"),
				base: fromToken("var(--bg-base)"),
				accent: fromToken("var(--accent)"),
				accentBackground: fromToken("var(--accent-bg)"),
				secondaryBorder: fromToken("var(--latte)"),
			},
		};
		reference.remove();
		return result;
	});
}

function expectShellStyles(
	actual: Awaited<ReturnType<typeof readStyles>>,
	label: string,
) {
	const { shell, card, badge, title, reason, body, credit, buttons } = actual;
	expect.soft(card, label + " card").toEqual({
		background: shell.card,
		shadow: shell.shadow,
		border: shell.border,
	});
	expect.soft(badge, label + " badge").toEqual({
		background: shell.accentBackground,
		color: shell.text,
	});
	expect.soft({ title, reason, body }, label + " text").toEqual({
		title: shell.text,
		reason: shell.text,
		body: shell.secondary,
	});
	expect.soft(credit, label + " credit hint").toEqual({
		background: shell.surface,
		color: shell.secondary,
		border: shell.border,
	});
	expect.soft(buttons, label + " actions").toMatchObject([
		{
			background: shell.accentBackground,
			image: "none",
			color: shell.text,
			border: shell.accent,
		},
		{
			background: shell.base,
			image: "none",
			color: shell.text,
			border: shell.secondaryBorder,
		},
		{ background: "rgba(0, 0, 0, 0)", image: "none", color: shell.secondary },
	]);
}

async function readBounds(locator: Locator) {
	await expect(locator).toBeVisible();
	const bounds = await locator.boundingBox();
	expect(bounds).not.toBeNull();
	return bounds!;
}

for (const viewport of viewports) {
	test("account prompt follows live shell themes and stays usable at " +
		viewport.width +
		"px", async ({ page, baseURL }, testInfo) => {
		await page.setViewportSize(viewport);
		await page.emulateMedia({ colorScheme: "light" });
		await openWebShell(page, baseURL, true);
		await useSystemTheme(page, viewport.width <= 390);
		await expect(page.getByTestId("web-login-prompt-card")).toHaveCount(0);
		const card = await openAccountPrompt(page);
		const submit = card.getByTestId("web-login-prompt-submit");
		const local = card.getByTestId("web-login-prompt-continue-local");
		const later = card.getByTestId("web-login-prompt-later");
		const samples = [];

		for (const [scheme, theme] of [
			["light", "espresso"],
			["dark", "midnight"],
		] as const) {
			await page.emulateMedia({ colorScheme: scheme });
			await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
			const bounds = await Promise.all(
				[card, submit, local, later].map(readBounds),
			);
			for (const { x, y, width, height } of bounds) {
				expect(x).toBeGreaterThanOrEqual(0);
				expect(y).toBeGreaterThanOrEqual(0);
				expect(x + width).toBeLessThanOrEqual(viewport.width);
				expect(y + height).toBeLessThanOrEqual(viewport.height);
			}
			const styles = await readStyles(card);
			expectShellStyles(styles, theme);

			const override = await page.addStyleTag({
				content:
					"html[data-theme] { --espresso-light: #303838; --text-primary: #ffffff; --text-secondary: #a6b6b6; --border-color: #5c7070; --bg-surface: #212929; --bg-base: #171e1e; --accent: #98d8cb; --accent-bg: #354945; --latte: #88aaaa; }",
			});
			const overridden = await readStyles(card);
			expectShellStyles(overridden, theme + " with overridden shell tokens");
			await override.evaluate((element) => element.remove());
			samples.push({ scheme, theme, bounds, styles, overridden });
		}
		await writeFile(
			testInfo.outputPath("styles.json"),
			JSON.stringify({ viewport, samples }, null, 2),
		);

		await submit.focus();
		await page.keyboard.press("Tab");
		await expect(local).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(later).toBeFocused();
		await page.keyboard.press("Shift+Tab");
		await expect(local).toBeFocused();
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(card).toHaveCount(0);
		await expect
			.poll(() =>
				page.evaluate(() =>
					localStorage.getItem("naia-web-login-prompt-dismissed"),
				),
			)
			.toMatch(/^\d{4}-\d{2}-\d{2}$/);

		await openAccountPrompt(page);
		await card.locator("h2").click();
		await expect(card).toBeVisible();
		await page
			.getByTestId("web-login-prompt-overlay")
			.click({ position: { x: 3, y: 3 } });
		await expect(card).toHaveCount(0);

		await openAccountPrompt(page);
		const continuation = await page.evaluateHandle(() => ({
			result: new Promise<string | undefined>((resolve) => {
				window.addEventListener(
					"naia-config-changed",
					() => {
						const config = JSON.parse(
							localStorage.getItem("naia-config") ?? "{}",
						);
						resolve(config.llmRoles?.main?.provider);
					},
					{ once: true },
				);
			}),
		}));
		await local.press("Enter");
		await expect(card).toHaveCount(0);
		expect(await continuation.evaluate(({ result }) => result)).toBe("webllm");
		await continuation.dispose();
	});
}

test("account prompt keeps the login redirect when no WebGPU action is available", async ({
	page,
	baseURL,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await openWebShell(page, baseURL, false);
	const card = await openAccountPrompt(page);
	await expect(card.getByTestId("web-login-prompt-continue-local")).toHaveCount(
		0,
	);
	const [request] = await Promise.all([
		page.waitForRequest(
			(request) =>
				request.isNavigationRequest() &&
				new URL(request.url()).pathname.endsWith("/ko/login"),
		),
		card.getByTestId("web-login-prompt-submit").press("Enter"),
	]);
	const login = new URL(request.url());
	expect(login.searchParams.get("source")).toBe("web");
	expect(login.searchParams.get("redirect_uri")).toBe(
		new URL("/app/auth/callback", baseURL).href,
	);
	expect(login.searchParams.get("state")).toBeTruthy();
});

test("choosing a cloud provider in the shell opens the cloud login prompt", async ({
	page,
	baseURL,
}, testInfo) => {
	await page.setViewportSize({ width: 1280, height: 720 });
	await openWebShell(page, baseURL, true);
	await openSettings(page);
	await page.getByRole("button", { name: "두뇌", exact: true }).click();
	const provider = page.getByLabel("프로바이더", { exact: true });
	if ((await provider.inputValue()) === "nextain")
		await provider.selectOption("webllm");
	await provider.selectOption("nextain");
	const card = await expectLoginPrompt(page);
	await expect(card).toContainText("클라우드 고성능 LLM 두뇌는 로그인 후");
	await expect(
		card.getByTestId("web-login-prompt-continue-local"),
	).toBeVisible();
	const styles = await readStyles(card);
	expectShellStyles(styles, "cloud provider prompt");
	await writeFile(
		testInfo.outputPath("styles.json"),
		JSON.stringify(styles, null, 2),
	);
});

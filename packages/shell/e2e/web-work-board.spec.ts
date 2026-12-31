import { type Page, expect, test } from "@playwright/test";

test.skip(process.env.NAIA_E2E_WEB !== "1", "requires the web shell");
if (process.env.NAIA_E2E_BROWSER_CHANNEL)
	test.use({ channel: process.env.NAIA_E2E_BROWSER_CHANNEL });

async function writeFixture(
	page: Page,
	mode: "registered" | "updated" | "broken",
) {
	await page.evaluate(async (state) => {
		const root = await navigator.storage.getDirectory();
		const adk = await root.getDirectoryHandle("naia-adk", { create: true });
		const ax = await adk.getDirectoryHandle(".ax", { create: true });
		const today = new Date();
		const date = [
			today.getFullYear(),
			String(today.getMonth() + 1).padStart(2, "0"),
			String(today.getDate()).padStart(2, "0"),
		].join("-");
		const files = {
			"work-ledger.json":
				state === "broken"
					? "{"
					: JSON.stringify({
							items: [
								{
									id: "a",
									role: "Ada",
									title: "Review manual",
									note: "Chapter 1",
									status: state === "updated" ? "done" : "open",
									due: date,
								},
								{
									id: "b",
									role: "Kai",
									title: "Confirm agenda",
									status: "waiting_human",
								},
								{ id: "c", role: "Rin", title: "Old draft", status: "dropped" },
							],
						}),
			"schedule.json": JSON.stringify({
				items: [
					{
						id: "m",
						title: "Morning meeting",
						start: `${date}T09:00`,
						kind: "schedule",
						status: "todo",
					},
					{
						id: "s",
						title: "Prepare report",
						start: `${date}T11:00`,
						kind: "task",
						status: "doing",
					},
				],
			}),
		};
		for (const [name, contents] of Object.entries(files)) {
			const stream = await (
				await ax.getFileHandle(name, { create: true })
			).createWritable();
			await stream.write(contents);
			await stream.close();
		}
		const channel = new BroadcastChannel("naia-ax-sync");
		channel.postMessage({
			scope: "work",
			action: "upsert",
			path: ".ax/work-ledger.json",
		});
		channel.close();
	}, mode);
}

for (const width of [390, 820, 1366]) {
	test.describe(`UC-WEB-WORK-1219 ${width}`, () => {
		test.use({
			viewport: { width, height: width === 820 ? 1180 : 844 },
			locale: "ko-KR",
			hasTouch: width < 1000,
			isMobile: width < 1000,
			serviceWorkers: "block",
			reducedMotion: "reduce",
		});
		test("monitors agent changes, filters work and opens the calendar", async ({
			page,
		}) => {
			await page.goto(process.env.NAIA_E2E_ENTRY || "/", {
				waitUntil: "domcontentloaded",
			});
			const drawer = page
				.locator(
					'[data-testid="web-home-narrow-apps-btn"]:visible,[data-testid="web-home-drawer-btn"]:visible',
				)
				.first();
			await drawer.click();
			const app = (id: string) =>
				page.getByTestId(`web-home-dialog-open-${id}`);
			await expect(app("projects")).toContainText("작업보드");
			await expect(app("workspace")).toContainText("파일 탐색기");
			await expect(app("schedule")).toContainText("일정");
			await expect(app("schedule").locator("img")).toHaveJSProperty(
				"naturalWidth",
				128,
			);
			await app("projects").click();
			const board = page.getByTestId("work-board");
			await expect(board.getByText("등록된 작업이 없습니다.")).toBeVisible();
			await writeFixture(page, "registered");
			await expect(board.getByRole("listitem")).toHaveCount(4);
			await expect(board.getByText("Morning meeting")).toHaveCount(0);
			await board.locator('[data-filter="active"]').click();
			await expect(board.getByRole("listitem")).toHaveCount(2);
			const search = board.getByRole("searchbox");
			await search.fill("ada");
			await expect(board.getByRole("listitem")).toHaveCount(1);
			await writeFixture(page, "updated");
			await expect(board.getByRole("listitem")).toHaveCount(0);
			await board.locator('[data-filter="done"]').press("Enter");
			await expect(board.getByText("Review manual")).toBeVisible();
			await board.getByRole("button", { name: "일정", exact: true }).click();
			const calendar = page.getByTestId("work-calendar");
			await expect(calendar.getByText("Morning meeting")).toBeVisible();
			await expect(calendar.getByText("Review manual")).toBeVisible();
			await calendar.evaluate((node) =>
				node.style.setProperty("--ui-font-scale", "1.5"),
			);
			await calendar.getByRole("button", { name: "다음 달" }).click();
			await expect(calendar.getByText("Review manual")).toHaveCount(0);
			await calendar.getByRole("button", { name: "오늘", exact: true }).click();
			await expect(calendar.getByText("Review manual")).toBeVisible();
			const bad = await calendar
				.locator("button:visible")
				.evaluateAll((nodes) =>
					nodes
						.filter(
							(node) =>
								node.getBoundingClientRect().height < 44 ||
								node.scrollWidth > node.clientWidth + 1,
						)
						.map((node) => node.getAttribute("aria-label")),
				);
			expect(bad).toEqual([]);
			expect(
				await calendar
					.locator(".work-scroll")
					.evaluate((e) => e.scrollWidth - e.clientWidth),
			).toBeLessThanOrEqual(1);
			await calendar.getByRole("button", { name: "닫기", exact: true }).click();
			await drawer.click();
			await app("schedule").click();
			await expect(calendar.getByText("Morning meeting")).toBeVisible();
			await calendar
				.getByRole("button", { name: "작업보드", exact: true })
				.click();
			await writeFixture(page, "broken");
			await expect(board.getByRole("alert")).toBeVisible();
			await writeFixture(page, "registered");
			await expect(board.getByRole("alert")).toHaveCount(0);
		});
	});
}

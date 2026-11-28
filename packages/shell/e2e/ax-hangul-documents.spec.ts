import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { openWebShellWithBgm, waitWebWorkspaceReady } from "./helpers/web-bgm";

test.skip(process.env.NAIA_E2E_WEB !== "1" || process.env.VITE_NAIA_WEB_LLM !== "fake",
	"requires the web runtime and isolated model responses");
test.setTimeout(120_000);

test.use({
	serviceWorkers: "block",
	viewport: { width: 1440, height: 900 },
	launchOptions: { executablePath: process.env.NAIA_E2E_CHROME_EXECUTABLE },
});

const fixtureDir = new URL("../src/apps/ax-dashboard/__tests__/fixtures/career-notice/", import.meta.url);
const original = fileURLToPath(new URL("career-notice-original.hwp", fixtureDir));
const template = fileURLToPath(new URL("career-notice-original.hwpx", fixtureDir));
const draft = fileURLToPath(new URL("career-notice-original.md", fixtureDir));
const approved = fileURLToPath(new URL("career-notice-review-copy.md", fixtureDir));
const output = "submission.hwpx";
const model = "gpt-6.1-terra";
const cors = {
	"access-control-allow-origin": "*",
	"access-control-allow-headers": "content-type,x-anyllm-key,authorization",
	"access-control-allow-methods": "GET,POST,OPTIONS",
};

function digest(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
}

async function openDocs(page: Page) {
	const tab = page.getByTestId("ax-tab-docs");
	const app = page.locator('button[data-app-id="ax-dashboard"]');
	await expect(app).toBeVisible();
	// The app bar can still be settling after restoring the web workspace.
	if (!await tab.isVisible()) {
		await app.focus();
		await app.press("Enter");
	}
	await tab.press("Enter");
}

async function selectDoc(page: Page, name: string) {
	await page.getByTestId(`ax-doc-item-${name}`).press("Enter");
}

async function upload(page: Page, path: string) {
	await page.getByTestId("ax-upload-doc-input").setInputFiles(path);
	await expect(page.getByTestId(`ax-doc-item-${basename(path)}`)).toBeVisible();
}

async function download(page: Page, fileName: string, path: string) {
	const transfer = page.waitForEvent("download");
	await page.getByTestId("ax-doc-download-btn").press("Enter");
	const file = await transfer;
	expect(file.suggestedFilename()).toBe(fileName);
	await file.saveAs(path);
	return readFile(path);
}

test("keeps a chosen HWP5 original read-only across reload and downloads its original bytes", async ({ page }, info) => {
	await page.context().route(/^https?:\/\/(?!(?:localhost|127\.0\.0\.1)(?::\d+)?\/)/, (route) => route.abort());
	await openWebShellWithBgm(page, { openBgm: false });
	await openDocs(page);
	await upload(page, original);
	await page.reload();
	await waitWebWorkspaceReady(page);
	await openDocs(page);
	await selectDoc(page, basename(original));
	await expect(page.getByRole("heading", { name: "지역 진로체험 프로그램 공지 (실습용)" })).toBeVisible();
	await expect(page.getByRole("cell", { name: "2026-12-07" })).toBeVisible();
	await expect(page.getByText("읽기 전용", { exact: true })).toBeVisible();
	await expect(page.getByRole("textbox", { name: "문서 편집기" })).toHaveCount(0);
	await expect(page.getByTestId("ax-doc-to-web-btn")).toHaveCount(0);
	const saved = await download(page, basename(original), info.outputPath("reopened-original.hwp"));
	expect(digest(saved)).toBe(digest(await readFile(original)));
});

test("offers both Hangul tools to Naia chat and downloads the HWPX filled from reopened approved Markdown", async ({ page }, info) => {
	const calls = [
		{ name: "skill_ax_hwp_read", args: { path: `work/docs/${basename(original)}` } },
		{
			name: "skill_ax_hwpx_fill",
			args: {
				templatePath: `work/docs/${basename(template)}`,
				markdownPath: `work/docs/${basename(draft)}`,
				outputPath: `work/docs/${output}`,
			},
		},
	];
	const requests: { visible: string[]; output?: string }[] = [];
	await page.context().route(/^https?:\/\/(?!(?:localhost|127\.0\.0\.1)(?::\d+)?\/)/, (route) => {
		if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
		return route.fulfill({ status: 404, headers: cors });
	});
	await page.context().route("**/v1/models", (route) => {
		if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
		return route.fulfill({ headers: cors, json: { data: [{ id: model, object: "model" }] } });
	});
	let nextTool = 0;
	await page.context().route("**/v1/chat/completions", (route) => {
		const request = route.request();
		if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
		const body = request.postDataJSON() as {
			tools?: { function: { name: string } }[];
			messages: { role: string; content: string }[];
		};
		const visible = body.tools?.map((tool) => tool.function.name) ?? [];
		const result = body.messages.at(-1);
		const output = result?.role === "tool" ? result.content : undefined;
		requests.push({ visible, output });
		const chunk = (delta: object, finish_reason: string | null = null) =>
			"data: " + JSON.stringify({ model, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n";
		let stream: string;
		if (output !== undefined) {
			stream = chunk({ content: `문서 도구 ${nextTool} 결과를 받았습니다.` }) + chunk({}, "stop");
		} else {
			const call = calls[nextTool++];
			stream = call && visible.includes(call.name)
				? chunk({ tool_calls: [{ index: 0, id: `ax-${nextTool}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] }) + chunk({}, "tool_calls")
				: chunk({ content: "요청한 문서 도구가 없습니다." }) + chunk({}, "stop");
		}
		return route.fulfill({ headers: cors, contentType: "text/event-stream", body: stream + "data: [DONE]\n\n" });
	});
	await page.addInitScript(() => localStorage.setItem("naia-remote-key", "ax-hangul-local-fixture"));
	await openWebShellWithBgm(page, { openBgm: false });
	await openDocs(page);
	for (const path of [original, template, draft]) await upload(page, path);

	await selectDoc(page, basename(draft));
	const editor = page.getByRole("textbox", { name: "문서 편집기" });
	await expect(editor).toHaveValue(await readFile(draft, "utf8"));
	await editor.fill((await readFile(draft, "utf8")).replace("2026-12-07", "2026-12-09"));
	await page.getByRole("button", { name: "저장 *", exact: true }).press("Enter");
	await expect(page.getByRole("button", { name: "저장됨", exact: true })).toBeDisabled();
	await page.reload();
	await waitWebWorkspaceReady(page);
	await openDocs(page);
	await selectDoc(page, basename(draft));
	await expect(editor).toHaveValue(await readFile(approved, "utf8"));
	const approvedBytes = await download(page, basename(draft), info.outputPath("approved.md"));
	expect(digest(approvedBytes)).toBe(digest(await readFile(approved)));

	await page.getByRole("button", { name: "설정", exact: true }).press("Enter");
	await page.getByRole("button", { name: "두뇌", exact: true }).press("Enter");
	await page.getByLabel("프로바이더", { exact: true }).selectOption("nextain");
	await page.getByLabel("메인 모델", { exact: true }).selectOption(model);
	await page.getByRole("button", { name: "적용", exact: true }).press("Enter");
	await expect(page.getByRole("button", { name: "적용됨!", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "설정 닫기", exact: true }).press("Enter");

	const input = page.locator(".naia-chat-area .chat-input");
	const send = page.locator(".naia-chat-area").getByRole("button", { name: "↑", exact: true });
	await input.fill("한글 원문의 본문과 붙임 표를 읽어 주세요.");
	await expect(send).toBeEnabled();
	await send.press("Enter");
	await expect.poll(() => requests[0]?.visible).toEqual(expect.arrayContaining(calls.map(({ name }) => name)));
	await expect(page.getByText("문서 도구 1 결과를 받았습니다.", { exact: true })).toBeVisible();
	const parsed = JSON.parse(requests.find((request) => request.output !== undefined)?.output ?? "null");
	expect(parsed).toMatchObject({ kind: "hwp5", paragraphs: ["지역 진로체험 프로그램 공지 (실습용)"] });
	expect(parsed.tables[0][2]).toEqual(["신청 마감", "2026-12-07"]);
	console.log("Naia chat advertised both tools and returned the original HWP5 table.");

	await input.fill("저장한 승인 마크다운을 별도 제출본에 채워 주세요.");
	await expect(send).toBeEnabled();
	await send.press("Enter");
	await expect(page.getByText("문서 도구 2 결과를 받았습니다.", { exact: true })).toBeVisible();
	const result = requests.filter((request) => request.output !== undefined).at(-1);
	expect(JSON.parse(result?.output ?? "null")).toMatchObject({ ok: true, path: `work/docs/${output}`, replacements: 1 });
	await openDocs(page);
	await selectDoc(page, output);
	await expect(page.getByRole("cell", { name: "2026-12-09" })).toBeVisible();
	const outputBytes = await download(page, output, info.outputPath(output));
	await page.getByTestId("ax-upload-doc-input").setInputFiles(info.outputPath(output));
	await selectDoc(page, "submission (2).hwpx");
	await expect(page.getByRole("cell", { name: "2026-12-09" })).toBeVisible();
	await expect(page.getByRole("row")).toHaveCount(4);
	await expect(page.getByRole("row").last().getByRole("cell")).toHaveCount(2);

	await selectDoc(page, basename(template));
	const storedTemplate = await download(page, basename(template), info.outputPath("template.hwpx"));
	expect(digest(storedTemplate)).toBe(digest(await readFile(template)));
	await selectDoc(page, basename(original));
	const storedOriginal = await download(page, basename(original), info.outputPath("source.hwp"));
	expect(digest(storedOriginal)).toBe(digest(await readFile(original)));
	console.log(JSON.stringify({
		original: digest(storedOriginal), template: digest(storedTemplate),
		approved: digest(approvedBytes), submission: digest(outputBytes),
	}));
});

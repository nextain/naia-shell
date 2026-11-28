import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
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

async function uploadMarkdown(page: Page, name: string, markdown: string) {
	await page.getByTestId("ax-upload-doc-input").setInputFiles({
		name, mimeType: "text/markdown", buffer: Buffer.from(markdown),
	});
	await expect(page.getByTestId(`ax-doc-item-${name}`)).toBeVisible();
}

async function readStoredMarkdown(page: Page, name: string) {
	return page.evaluate(async (fileName) => {
		const root = await navigator.storage.getDirectory();
		const adk = await root.getDirectoryHandle("naia-adk");
		const work = await adk.getDirectoryHandle("work");
		const docs = await work.getDirectoryHandle("docs");
		return (await (await docs.getFileHandle(fileName)).getFile()).text();
	}, name);
}

async function delayMarkdownWrites(page: Page, name: string, count: number) {
	// Keep the native OPFS write and delay only its commit.
	const gate = await page.evaluateHandle(({ name, count }) => {
		const writes: (() => void)[] = [];
		const createWritable = FileSystemFileHandle.prototype.createWritable;
		FileSystemFileHandle.prototype.createWritable = async function (options) {
			const stream = await createWritable.call(this, options);
			if (this.name === name) {
				const close = stream.close.bind(stream);
				stream.close = async () => {
					if (writes.length < count) {
						await new Promise<void>((resolve) => writes.push(resolve));
					}
					await close();
				};
			}
			return stream;
		};
		return writes;
	}, { name, count });
	return {
		waitFor: (number: number) => expect.poll(() => gate.evaluate((writes) => writes.length)).toBe(number),
		release: (number: number) => gate.evaluate((writes, index) => writes[index - 1](), number),
	};
}

async function openRevisionDocs(page: Page) {
	await page.context().route(/^https?:\/\/(?!(?:localhost|127\.0\.0\.1)(?::\d+)?\/)/, (route) => route.abort());
	await openWebShellWithBgm(page, { openBgm: false });
	await openDocs(page);
}

test("keeps queued Markdown saves tied to their own document and edits", async ({ page }) => {
	const name = "승인 공고.md";
	const other = "別の草稿.md";
	const initial = "# 승인 전";
	const firstSave = "# 첫 번째 승인";
	const secondSave = "# 두 번째 승인";
	const otherDraft = "# 다른 문서의 미저장 편집";
	await openRevisionDocs(page);
	await uploadMarkdown(page, name, initial);
	await uploadMarkdown(page, other, "# 保存済み");
	await selectDoc(page, name);
	const editor = page.getByRole("textbox", { name: "문서 편집기" });
	const save = page.getByRole("button", { name: "저장 *", exact: true });
	await expect(editor).toHaveValue(initial);
	const writes = await delayMarkdownWrites(page, name, 2);

	await editor.fill(firstSave);
	await save.press("Enter");
	await writes.waitFor(1);
	await expect(save).toBeEnabled();
	expect(await readStoredMarkdown(page, name)).toBe(initial);
	await editor.fill(secondSave);
	await editor.press("Control+s");
	await selectDoc(page, other);
	await expect(editor).toHaveValue("# 保存済み");
	await editor.fill(otherDraft);

	await writes.release(1);
	await writes.waitFor(2);
	expect(await readStoredMarkdown(page, name)).toBe(firstSave);
	expect(await readStoredMarkdown(page, other)).toBe("# 保存済み");
	await expect(editor).toHaveValue(otherDraft);
	await expect(save).toBeEnabled();
	await selectDoc(page, name);
	await expect(editor).toHaveValue(secondSave);
	await expect(save).toBeEnabled();
	await writes.release(2);
	await expect(page.getByRole("button", { name: "저장됨", exact: true })).toBeDisabled();
	expect(await readStoredMarkdown(page, name)).toBe(secondSave);

	await page.setViewportSize({ width: 900, height: 800 });
	await selectDoc(page, other);
	await expect(editor).toHaveValue(otherDraft);
	await expect(editor).toBeInViewport();
	await expect(save).toBeInViewport();
	await editor.press("Control+s");
	await expect(page.getByRole("button", { name: "저장됨", exact: true })).toBeDisabled();
	expect(await readStoredMarkdown(page, other)).toBe(otherDraft);
});

for (const action of ["download", "web preview"] as const) {
	test(`auto-saves the requested Markdown revision for ${action} and keeps later edits`, async ({ page }, info) => {
		const name = "審査 승인본.md";
		const initial = "# 저장된 원본";
		const requested = "# 승인한 마감일";
		const later = "# 이어서 편집하는 마감일";
		const latest = "# 다시 저장한 마감일";
		await openRevisionDocs(page);
		await uploadMarkdown(page, name, initial);
		await selectDoc(page, name);
		const editor = page.getByRole("textbox", { name: "문서 편집기" });
		await expect(editor).toHaveValue(initial);
		await editor.fill(requested);
		const writes = await delayMarkdownWrites(page, name, 2);
		const transfer = action === "download" ? page.waitForEvent("download") : null;
		await page.getByTestId(action === "download" ? "ax-doc-download-btn" : "ax-doc-to-web-btn").press("Enter");
		await writes.waitFor(1);
		expect(await readStoredMarkdown(page, name)).toBe(initial);
		await editor.fill(later);
		await editor.press("Control+s");
		await writes.release(1);
		await writes.waitFor(2);

		if (transfer) {
			const file = await transfer;
			expect(file.suggestedFilename()).toBe(name);
			const path = info.outputPath(name);
			await file.saveAs(path);
			expect(await readFile(path)).toEqual(Buffer.from(requested));
		}
		expect(await readStoredMarkdown(page, name)).toBe(requested);
		await expect(editor).toHaveValue(later);
		await expect(page.getByRole("button", { name: "저장 *", exact: true })).toBeEnabled();
		await editor.fill(latest);
		await writes.release(2);
		await expect.poll(() => readStoredMarkdown(page, name)).toBe(later);
		if (!transfer) {
			const iframe = page.getByTestId("ax-vibe-iframe");
			await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
			await expect(iframe.contentFrame().getByRole("heading", { name: "승인한 마감일" })).toBeVisible();
			await expect(page.getByTestId("ax-vibe-item-審査 승인본.html")).toBeVisible();
			await openDocs(page);
		}
		await expect(editor).toHaveValue(latest);
		await expect(page.getByRole("button", { name: "저장 *", exact: true })).toBeEnabled();
		await editor.press("Control+s");
		await expect(page.getByRole("button", { name: "저장됨", exact: true })).toBeDisabled();
		expect(await readStoredMarkdown(page, name)).toBe(latest);
	});

	test(`uses the loaded Markdown revision for ${action} from a saved state`, async ({ page }, info) => {
		const name = "決裁 승인.md";
		const htmlName = "決裁 승인.html";
		await openRevisionDocs(page);
		await uploadMarkdown(page, name, "# Approved A");
		const editor = page.getByRole("textbox", { name: "문서 편집기" });
		await expect(editor).toHaveValue("# Approved A");
		await expect(page.getByRole("button", { name: "저장됨", exact: true })).toBeDisabled();
		const gate = await page.evaluateHandle(({ name, htmlName, pauseHtmlWrite }) => {
			const state = {
				released: false,
				readBlocked: false,
				writeBlocked: false,
				releaseRead: () => {},
				releaseWrite: () => {},
			};
			const getFile = FileSystemFileHandle.prototype.getFile;
			FileSystemFileHandle.prototype.getFile = async function () {
				if (!state.released && this.name === name && !state.readBlocked) {
					state.readBlocked = true;
					await new Promise<void>((resolve) => { state.releaseRead = resolve; });
				}
				return getFile.call(this);
			};
			if (pauseHtmlWrite) {
				const createWritable = FileSystemFileHandle.prototype.createWritable;
				FileSystemFileHandle.prototype.createWritable = async function (options) {
					const stream = await createWritable.call(this, options);
					if (!state.released && this.name === htmlName && !state.writeBlocked) {
						const close = stream.close.bind(stream);
						stream.close = async () => {
							if (!state.released && !state.writeBlocked) {
								state.writeBlocked = true;
								await new Promise<void>((resolve) => { state.releaseWrite = resolve; });
							}
							await close();
						};
					}
					return stream;
				};
			}
			return state;
		}, { name, htmlName, pauseHtmlWrite: action === "web preview" });

		const transfer = action === "download" ? page.waitForEvent("download") : null;
		await page.getByTestId(action === "download" ? "ax-doc-download-btn" : "ax-doc-to-web-btn").press("Enter");
		if (action === "web preview") {
			await expect.poll(() => gate.evaluate((s) => s.readBlocked || s.writeBlocked)).toBe(true);
		}
		await editor.fill("# Later B");
		await editor.press("Control+s");
		const readBlocked = await gate.evaluate((s) => s.readBlocked);
		if (readBlocked) {
			await expect(page.getByRole("button", { name: "저장됨", exact: true })).toBeDisabled();
			expect(await readStoredMarkdown(page, name)).toBe("# Later B");
		}
		await gate.evaluate((s) => {
			s.released = true;
			s.releaseRead();
			s.releaseWrite();
		});
		await expect.poll(async () => {
			try {
				return await readStoredMarkdown(page, name);
			} catch {
				return null;
			}
		}).toBe("# Later B");
		if (transfer) {
			const file = await transfer;
			expect(file.suggestedFilename()).toBe(name);
			const out = info.outputPath(name);
			await file.saveAs(out);
			expect(await readFile(out, "utf8")).toBe("# Approved A");
		} else {
			const heading = page.getByTestId("ax-vibe-iframe").contentFrame().getByRole("heading").first();
			await expect(heading).toBeVisible();
			expect(await heading.textContent()).toBe("Approved A");
		}
	});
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

test("discovers hangul-documents skill without teacher setup, processes Korean-named HWP/HWPX budget+deadline, and reports unsupported HWP5", async ({ page }, info) => {
	const originalBytes = await readFile(original);
	const rawTemplateBytes = await readFile(template);
	const unzipped = unzipSync(new Uint8Array(rawTemplateBytes));
	const sectionXml = strFromU8(unzipped["Contents/section0.xml"]);
	let rowIndex = -1;
	const thirdColumn = ["비고", "안내", "마감", "예산"];
	const budgetSectionXml = sectionXml
		.replace(/<hp:tr>.*?<\/hp:tr>/gs, (tr) => {
			const second = [...tr.matchAll(/<hp:tc(?=\s)[\s\S]*?<\/hp:tc>/g)][1]?.[0];
			if (!second) throw new Error("fixture row has no second cell");
			const third = second
				.replace('colAddr="1"', 'colAddr="2"')
				.replace(/<hp:t>[^<]*<\/hp:t>/, () => `<hp:t>${thirdColumn[++rowIndex]}</hp:t>`);
			return tr.replace("</hp:tr>", () => `${third}</hp:tr>`);
		})
		.replace('colCnt="2"', 'colCnt="3"')
		.replace("비용", "합계");
	unzipped["Contents/section0.xml"] = strToU8(budgetSectionXml);
	const budgetTemplateBytes = Buffer.from(zipSync(unzipped));

	const corruptedHwpBytes = Buffer.from(originalBytes);
	new DataView(
		corruptedHwpBytes.buffer,
		corruptedHwpBytes.byteOffset,
		corruptedHwpBytes.byteLength,
	).setUint16(30, 16, true);

	const koreanOriginalName = "진로체험_공고_원본.hwp";
	const koreanTemplateName = "진로체험_제출_양식.hwpx";
	const koreanApprovedName = "진로체험_승인본.md";
	const koreanOutputName = "진로체험_제출본.hwpx";
	const koreanUnsupportedName = "손상된_공문.hwp";
	const approvedMd = [
		"# 지역 진로체험 프로그램 공지 (실습용)",
		"",
		"| 항목 | 안내 | 비고 |",
		"| --- | --- | --- |",
		"| 대상 | 중학생 | 안내 |",
		"| 신청 마감 | 2026-12-09 | 마감 |",
		"| 합계 | 12000원 | 확정 |",
	].join("\n");

	const calls = [
		{ name: "skill_ax_hwp_read", args: { path: `work/docs/${koreanOriginalName}` } },
		{
			name: "skill_ax_hwpx_fill",
			args: {
				templatePath: `work/docs/${koreanTemplateName}`,
				markdownPath: `work/docs/${koreanApprovedName}`,
				outputPath: `work/docs/${koreanOutputName}`,
			},
		},
		{ name: "skill_ax_hwp_read", args: { path: `work/docs/${koreanOutputName}` } },
		{ name: "skill_ax_hwp_read", args: { path: `work/docs/${koreanUnsupportedName}` } },
	];

	const requests: { system: string; visible: string[]; output?: string }[] = [];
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
		const system = body.messages.find((m) => m.role === "system")?.content ?? "";
		const visible = body.tools?.map((tool) => tool.function.name) ?? [];
		const result = body.messages.at(-1);
		const toolOutput = result?.role === "tool" ? result.content : undefined;
		requests.push({ system, visible, output: toolOutput });
		const chunk = (delta: object, finish_reason: string | null = null) =>
			"data: " + JSON.stringify({ model, choices: [{ index: 0, delta, finish_reason }] }) + "\n\n";
		let stream: string;
		if (toolOutput !== undefined) {
			stream = chunk({ content: `한글 스킬 단계 ${nextTool} 완료.` }) + chunk({}, "stop");
		} else {
			const call = calls[nextTool++];
			stream = call && visible.includes(call.name)
				? chunk({ tool_calls: [{ index: 0, id: `ko-${nextTool}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] }) + chunk({}, "tool_calls")
				: chunk({ content: "요청한 문서 도구가 없습니다." }) + chunk({}, "stop");
		}
		return route.fulfill({ headers: cors, contentType: "text/event-stream", body: stream + "data: [DONE]\n\n" });
	});

	await page.addInitScript(() => localStorage.setItem("naia-remote-key", "ax-hangul-local-fixture"));
	await openWebShellWithBgm(page, { openBgm: false });
	await openDocs(page);

	await page.getByTestId("ax-upload-doc-input").setInputFiles([
		{ name: koreanOriginalName, mimeType: "application/x-hwp", buffer: originalBytes },
		{ name: koreanTemplateName, mimeType: "application/haansofthwpx", buffer: budgetTemplateBytes },
		{ name: koreanApprovedName, mimeType: "text/markdown", buffer: Buffer.from(approvedMd, "utf8") },
		{ name: koreanUnsupportedName, mimeType: "application/x-hwp", buffer: corruptedHwpBytes },
	]);
	await expect(page.getByTestId(`ax-doc-item-${koreanOriginalName}`)).toBeVisible();
	await expect(page.getByTestId(`ax-doc-item-${koreanTemplateName}`)).toBeVisible();
	await expect(page.getByTestId(`ax-doc-item-${koreanApprovedName}`)).toBeVisible();
	await expect(page.getByTestId(`ax-doc-item-${koreanUnsupportedName}`)).toBeVisible();

	await page.getByRole("button", { name: "설정", exact: true }).press("Enter");
	await page.getByRole("button", { name: "두뇌", exact: true }).press("Enter");
	await page.getByLabel("프로바이더", { exact: true }).selectOption("nextain");
	await page.getByLabel("메인 모델", { exact: true }).selectOption(model);
	await page.getByRole("button", { name: "적용", exact: true }).press("Enter");
	await expect(page.getByRole("button", { name: "적용됨!", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "설정 닫기", exact: true }).press("Enter");

	const input = page.locator(".naia-chat-area .chat-input");
	const send = page.locator(".naia-chat-area").getByRole("button", { name: "↑", exact: true });
	const prompts = [
		"한글명 공문 원본의 본문과 붙임 표를 읽어 주세요.",
		"승인한 마크다운의 수정된 금액과 마감일로 별도 HWPX 사본을 만들어 주세요.",
		"생성한 HWPX 사본을 다시 열어 행·열·합계·마감을 확인해 주세요.",
		"손상된 공문 HWP도 읽어 주세요.",
	];

	for (let i = 0; i < prompts.length; i += 1) {
		await input.fill(prompts[i]);
		await expect(send).toBeEnabled();
		await send.press("Enter");
		await expect(page.getByText(`한글 스킬 단계 ${i + 1} 완료.`, { exact: true })).toBeVisible();
	}

	// Verify bundled hangul-documents skill was discovered in the system prompt without teacher setup
	expect(requests[0]?.system).toContain("hangul-documents");
	expect(requests[0]?.system).toContain("skill_ax_hwp_read");
	expect(requests[0]?.system).toContain("skill_ax_hwpx_fill");
	expect(requests[0]?.visible).toEqual(
		expect.arrayContaining([
			"skill_ax_doc_list",
			"skill_ax_doc_read",
			"skill_ax_doc_write",
			"skill_ax_hwp_read",
			"skill_ax_hwpx_fill",
		]),
	);

	const toolOutputs = requests
		.filter((r) => r.output !== undefined)
		.map((r) => r.output as string);
	expect(toolOutputs).toHaveLength(4);

	const readOriginal = JSON.parse(toolOutputs[0]);
	expect(readOriginal).toMatchObject({
		kind: "hwp5",
		paragraphs: ["지역 진로체험 프로그램 공지 (실습용)"],
	});
	expect(readOriginal.tables[0][2]).toEqual(["신청 마감", "2026-12-07"]);

	const fillResult = JSON.parse(toolOutputs[1]);
	expect(fillResult).toMatchObject({
		ok: true,
		path: `work/docs/${koreanOutputName}`,
		replacements: 3,
	});

	const reopenedSubmission = JSON.parse(toolOutputs[2]);
	expect(reopenedSubmission.kind).toBe("hwpx");
	expect(reopenedSubmission.tables[0]).toEqual([
		["항목", "안내", "비고"],
		["대상", "중학생", "안내"],
		["신청 마감", "2026-12-09", "마감"],
		["합계", "12000원", "확정"],
	]);

	expect(toolOutputs[3]).toContain("ax_hwp_unsupported");

	await openDocs(page);
	await selectDoc(page, koreanOutputName);
	await expect(page.getByRole("cell", { name: "2026-12-09" })).toBeVisible();
	await expect(page.getByRole("cell", { name: "12000원" })).toBeVisible();
	await expect(page.getByRole("row")).toHaveCount(4);
	await expect(page.getByRole("row").last().getByRole("cell")).toHaveCount(3);
	const downloadedSubmission = await download(
		page,
		koreanOutputName,
		info.outputPath(koreanOutputName),
	);

	await selectDoc(page, koreanOriginalName);
	const storedOriginal = await download(
		page,
		koreanOriginalName,
		info.outputPath("stored-korean-original.hwp"),
	);
	expect(digest(storedOriginal)).toBe(digest(originalBytes));

	await selectDoc(page, koreanTemplateName);
	const storedTemplate = await download(
		page,
		koreanTemplateName,
		info.outputPath("stored-korean-template.hwpx"),
	);
	expect(digest(storedTemplate)).toBe(digest(budgetTemplateBytes));

	console.log(
		JSON.stringify({
			skillDiscovered: "hangul-documents",
			toolsExposed: [
				"skill_ax_doc_list",
				"skill_ax_doc_read",
				"skill_ax_doc_write",
				"skill_ax_hwp_read",
				"skill_ax_hwpx_fill",
			],
			original: { name: koreanOriginalName, sha256: digest(storedOriginal) },
			template: { name: koreanTemplateName, sha256: digest(storedTemplate) },
			submission: {
				name: koreanOutputName,
				path: `work/docs/${koreanOutputName}`,
				sha256: digest(downloadedSubmission),
				rows: reopenedSubmission.tables[0].length,
				cols: reopenedSubmission.tables[0][0].length,
			},
			unsupported: toolOutputs[3],
		}),
	);
});

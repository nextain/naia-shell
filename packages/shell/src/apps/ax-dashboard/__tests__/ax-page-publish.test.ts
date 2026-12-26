// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { shouldAutoApproveWebOpfsWrite } from "../../../lib/web-runtime/chat-code-approval";
import { createMemoryWebFs } from "../../../lib/web-runtime/web-fs";
import type {
	StaticPageDeployInput,
	StaticPageItem,
} from "../../workspace/staticPagesApi";
import { AX_DASHBOARD_TOOLS } from "../ax-tool-specs";
import { AX_TOOL_NAMES, executeAxTool, previewAxPagePublish } from "../ax-tools";

function makeDeployed(overrides: Partial<StaticPageItem> = {}): StaticPageItem {
	return {
		page_slug: "app",
		title: "",
		visibility: "private",
		entry_file: "index.html",
		total_bytes: 10,
		file_count: 1,
		public_url: "https://p.naia.land/alice/app",
		private_url: "https://p.naia.land/alice/app?token=t",
		updated_at: "2026-12-15T00:00:00Z",
		...overrides,
	};
}

async function makeFs() {
	const fs = createMemoryWebFs();
	await fs.writeBytes(
		"naia-adk/work/vibe/index.html",
		new TextEncoder().encode("<h1>hi</h1>"),
	);
	await fs.writeBytes(
		"naia-adk/work/site/index.html",
		new TextEncoder().encode("<h1>site</h1>"),
	);
	await fs.writeBytes(
		"naia-adk/work/site/assets/a.css",
		new TextEncoder().encode("h1{color:red}"),
	);
	return fs;
}

describe("skill_ax_page_publish", () => {
	it("applies the total byte limit without per-file or file-count caps", async () => {
		const fs = createMemoryWebFs();
		for (let i = 0; i < 201; i++) {
			await fs.writeBytes("naia-adk/work/demo/" + i + ".css", "x");
		}
		const source = { source_path: "work/demo" };
		await fs.writeBytes("naia-adk/work/demo/index.html", new Uint8Array(5 * 1024 * 1024 - 201));
		const preview = await previewAxPagePublish(source, fs);
		expect(preview.files).toHaveLength(202);
		expect(preview.totalBytes).toBe(5 * 1024 * 1024);
		await fs.writeBytes("naia-adk/work/demo/extra.css", "x");
		await expect(previewAxPagePublish(source, fs)).rejects.toThrow("ax_publish_total_too_large");
	});
	it("is registered in tool names and specs with source_path required", () => {
		expect(AX_TOOL_NAMES).toContain("skill_ax_page_publish");
		const spec = AX_DASHBOARD_TOOLS.find(
			(tool) => tool.name === "skill_ax_page_publish",
		);
		expect(spec).toBeTruthy();
		expect(spec?.parameters.required).toContain("source_path");
	});

	it("deploys a single file immediately as private with index.html mapping", async () => {
		const fs = await makeFs();
		let seenInput: StaticPageDeployInput | undefined;
		const deploy = vi.fn(async (input: StaticPageDeployInput) => {
			seenInput = input;
			return makeDeployed();
		});
		const res = await executeAxTool(
			"skill_ax_page_publish",
			{ source_path: "work/vibe/index.html" },
			{ fs, deployStaticPageImpl: deploy },
		);
		expect(res.isError).toBeFalsy();
		expect(deploy).toHaveBeenCalledTimes(1);
		const input = seenInput as StaticPageDeployInput;
		expect(input.visibility).toBe("private");
		expect(input.files).toEqual([
			{ path: "index.html", content_base64: expect.any(String) },
		]);
		const parsed = JSON.parse(res.output) as Record<string, unknown>;
		expect(parsed.ok).toBe(true);
		expect(parsed.visibility).toBe("private");
		expect(parsed.private_url).toBe("https://p.naia.land/alice/app?token=t");
	});

	it("normalizes a /workspace/ prefix", async () => {
		const fs = await makeFs();
		const deploy = vi.fn(async () => makeDeployed());
		const res = await executeAxTool(
			"skill_ax_page_publish",
			{ source_path: "/workspace/work/vibe/index.html" },
			{ fs, deployStaticPageImpl: deploy },
		);
		expect(res.isError).toBeFalsy();
		expect(JSON.parse(res.output)).toMatchObject({
			source_path: "work/vibe/index.html",
		});
	});

	it("recursively collects a folder with relative paths", async () => {
		const fs = await makeFs();
		let seenInput: StaticPageDeployInput | undefined;
		const deploy = vi.fn(async (input: StaticPageDeployInput) => {
			seenInput = input;
			return makeDeployed({ file_count: 2, total_bytes: 30 });
		});
		const res = await executeAxTool(
			"skill_ax_page_publish",
			{ source_path: "work/site", visibility: "private" },
			{ fs, deployStaticPageImpl: deploy },
		);
		expect(res.isError).toBeFalsy();
		if (!seenInput) throw new Error("deploy was not called");
		const input: StaticPageDeployInput = seenInput;
		expect(
			input.files.map((file: { path: string }) => file.path).sort(),
		).toEqual(["assets/a.css", "index.html"]);
	});

	it("rejects path traversal, ax/ roots, missing sources, and bad params", async () => {
		const fs = await makeFs();
		const deploy = vi.fn(async () => makeDeployed());
		const cases: Record<string, unknown>[] = [
			{ source_path: "work/../ax/schedule.json" },
			{ source_path: "ax/schedule.json" },
			{ source_path: "work/missing.html" },
			{ source_path: "work/vibe/index.html", visibility: "everyone" },
			{ source_path: "work/vibe/index.html", page_slug: "Bad Slug!" },
			{},
		];
		for (const args of cases) {
			const res = await executeAxTool("skill_ax_page_publish", args, {
				fs,
				deployStaticPageImpl: deploy,
			});
			expect(res.isError).toBe(true);
		}
		expect(deploy).not.toHaveBeenCalled();
	});

	it("is never session auto-approved", () => {
		expect(
			shouldAutoApproveWebOpfsWrite({
				toolName: "skill_ax_page_publish",
				args: { source_path: "work/vibe/index.html" },
			}),
		).toBe(false);
		expect(
			shouldAutoApproveWebOpfsWrite({
				toolName: "skill_ax_page_publish",
				args: { source_path: "work/vibe/index.html", visibility: "public" },
			}),
		).toBe(false);
	});
});

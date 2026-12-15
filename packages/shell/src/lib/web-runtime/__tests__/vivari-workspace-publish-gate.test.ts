// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { StaticPageItem } from "../../../apps/workspace/staticPagesApi";
import { createVivariWorkspaceHandler } from "../vivari-workspace-rpc";
import { createMemoryWebFs } from "../web-fs";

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
	return fs;
}

describe("skill_ax_page_publish approval gate (vivari-workspace-rpc)", () => {
	it("runs private deploys immediately without an approval channel", async () => {
		const fs = await makeFs();
		const deploy = vi.fn(async () => makeDeployed());
		// No authorizeWrite at all: a private token link must still deploy.
		const handle = createVivariWorkspaceHandler({
			fs,
			deployStaticPageImpl: deploy,
		});
		const result = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_page_publish",
			args: { source_path: "work/vibe/index.html" },
		})) as { output: string; isError: boolean };
		expect(result.isError).toBe(false);
		expect(deploy).toHaveBeenCalledTimes(1);
		expect(JSON.parse(result.output)).toMatchObject({
			ok: true,
			visibility: "private",
		});
	});

	it("requires explicit approval for public deploys and names path, slug, and scope", async () => {
		const fs = await makeFs();
		const deploy = vi.fn(async () =>
			makeDeployed({ visibility: "public", page_slug: "site" }),
		);
		const seen: Array<{ change: unknown; payload: unknown }> = [];
		const handle = createVivariWorkspaceHandler({
			fs,
			deployStaticPageImpl: deploy,
			authorizeWrite: async (change, payload) => {
				seen.push({ change, payload });
				return true;
			},
		});
		const result = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_page_publish",
			args: { source_path: "work/site", visibility: "public" },
		})) as { output: string; isError: boolean };
		expect(result.isError).toBe(false);
		expect(deploy).toHaveBeenCalledTimes(1);
		expect(seen).toHaveLength(1);
		const content = (seen[0].payload as { content: string }).content;
		expect(content).toContain("work/site");
		expect(content).toContain("site");
		expect(content).toContain("public");
		expect(content).toContain("p.naia.land");
		expect(content).toContain("index.html");
	});

	it("never calls the gateway when the user refuses a public deploy", async () => {
		const fs = await makeFs();
		const deploy = vi.fn(async () => makeDeployed({ visibility: "public" }));
		const handle = createVivariWorkspaceHandler({
			fs,
			deployStaticPageImpl: deploy,
			authorizeWrite: async () => false,
		});
		const result = (await handle({
			operation: "ax_tool",
			tool: "skill_ax_page_publish",
			args: { source_path: "work/site", visibility: "public" },
		})) as { output: string; isError: boolean };
		expect(result.isError).toBe(true);
		expect(deploy).not.toHaveBeenCalled();
		expect(JSON.parse(result.output)).toMatchObject({
			publish_cancelled_by_user: true,
			visibility: "public",
		});
	});
});

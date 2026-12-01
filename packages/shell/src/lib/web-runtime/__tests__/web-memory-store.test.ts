import { afterEach, describe, expect, it } from "vitest";
import { routeCommand } from "../router";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";
import {
	countWebMemoryFacts,
	deleteWebMemoryFact,
	listWebMemoryFacts,
	saveWebMemoryFact,
	searchWebMemoryFacts,
} from "../web-memory-store";

describe("web-memory-store", () => {
	afterEach(() => {
		setWebFsForTests(null);
	});

	it("saves, lists, searches, counts, and deletes memory facts in OPFS", async () => {
		const fs = createMemoryWebFs();
		expect(await countWebMemoryFacts(fs)).toBe(0);

		const f1 = await saveWebMemoryFact(
			{
				content: "User prefers TypeScript strict mode for web builds",
				category: "preferences",
				source: "chat",
			},
			fs,
		);
		const f2 = await saveWebMemoryFact(
			{
				content: "Weekly AX review meeting is on Fridays at 10am",
				category: "schedule",
				source: "chat",
			},
			fs,
		);

		expect(f1.id).toBeTruthy();
		expect(f1.id).not.toBe(f2.id);
		expect(await countWebMemoryFacts(fs)).toBe(2);

		const listed = await listWebMemoryFacts(fs);
		expect(listed).toHaveLength(2);

		const hits = await searchWebMemoryFacts("typescript web", 5, fs);
		expect(hits).toHaveLength(1);
		expect(hits[0]?.id).toBe(f1.id);

		expect(await deleteWebMemoryFact(f1.id, fs)).toBe(true);
		expect(await deleteWebMemoryFact("nonexistent", fs)).toBe(false);
		expect(await countWebMemoryFacts(fs)).toBe(1);
	});

	it("recovers gracefully from corrupted memory-facts.json", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/naia-settings/memory-facts.json",
			"{not-valid-json",
		);
		expect(await listWebMemoryFacts(fs)).toEqual([]);
		const saved = await saveWebMemoryFact({ content: "Fresh fact" }, fs);
		expect(saved.content).toBe("Fresh fact");
		expect(await countWebMemoryFacts(fs)).toBe(1);
	});

	it("wires memory_get_all_facts, memory_delete_fact, and memory_pending_count in web router", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);

		const saved = await saveWebMemoryFact(
			{ content: "Router memory fact", category: "work", source: "test" },
			fs,
		);
		const all = (await routeCommand("memory_get_all_facts")) as Array<{
			id: string;
			content: string;
			topics: string[];
			createdAt: number;
		}>;
		expect(all).toHaveLength(1);
		expect(all[0]).toMatchObject({
			id: saved.id,
			content: "Router memory fact",
			topics: ["work"],
		});
		expect(typeof all[0]?.createdAt).toBe("number");

		expect(await routeCommand("memory_pending_count")).toBe(0);
		expect(
			await routeCommand("memory_delete_fact", { factId: saved.id }),
		).toBe(true);
		expect(await routeCommand("memory_get_all_facts")).toEqual([]);
	});

	it("serializes concurrent saveWebMemoryFact calls so both facts are preserved", async () => {
		const fs = createMemoryWebFs();
		const [a, b] = await Promise.all([
			saveWebMemoryFact({ content: "Concurrent fact A", category: "c1" }, fs),
			saveWebMemoryFact({ content: "Concurrent fact B", category: "c2" }, fs),
		]);
		expect(a.id).not.toBe(b.id);
		expect(await countWebMemoryFacts(fs)).toBe(2);
		const listed = await listWebMemoryFacts(fs);
		expect(listed.map((f) => f.content).sort()).toEqual([
			"Concurrent fact A",
			"Concurrent fact B",
		]);
	});

	it("enforces namespace validation, sensitive sourcePath blocking, and secret masking on save", async () => {
		const fs = createMemoryWebFs();
		const saved = await saveWebMemoryFact(
			{
				content: "Token api_key=sk-test-secret-999999 saved safely",
				namespace: "org:team-1",
				tags: ["security", "ops"],
				sourcePath: "work/runbook.md",
			},
			fs,
		);
		expect(saved.namespace).toBe("org:team-1");
		expect(saved.tags).toEqual(["security", "ops"]);
		expect(saved.sourcePath).toBe("work/runbook.md");
		expect(saved.content).toContain("[REDACTED]");
		expect(saved.content).not.toContain("sk-test-secret-999999");

		await expect(
			saveWebMemoryFact({ content: "Bad ns", namespace: "invalid-ns" }, fs),
		).rejects.toThrow("invalid_memory_namespace");

		await expect(
			saveWebMemoryFact(
				{ content: "Private", sourcePath: "data-private/keys.txt" },
				fs,
			),
		).rejects.toThrow("memory_sensitive_path_blocked");
	});
});

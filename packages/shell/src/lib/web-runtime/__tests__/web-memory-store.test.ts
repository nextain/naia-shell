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

	it("preserves corrupted memory-facts.json and throws memory_store_corrupt on write/delete", async () => {
		const fs = createMemoryWebFs();
		const corruptPayload = "{not-valid-json";
		await fs.writeBytes(
			"naia-adk/naia-settings/memory-facts.json",
			corruptPayload,
		);
		expect(await listWebMemoryFacts(fs)).toEqual([]);
		await expect(
			saveWebMemoryFact({ content: "Fresh fact" }, fs),
		).rejects.toThrow("memory_store_corrupt");
		await expect(deleteWebMemoryFact("any-id", fs)).rejects.toThrow(
			"memory_store_corrupt",
		);
		expect(
			await fs.readText("naia-adk/naia-settings/memory-facts.json"),
		).toBe(corruptPayload);

		const nonArrayPayload = '{"unexpected":true}';
		await fs.writeBytes(
			"naia-adk/naia-settings/memory-facts.json",
			nonArrayPayload,
		);
		await expect(
			saveWebMemoryFact({ content: "Fresh fact 2" }, fs),
		).rejects.toThrow("memory_store_corrupt");
		expect(
			await fs.readText("naia-adk/naia-settings/memory-facts.json"),
		).toBe(nonArrayPayload);
	});

	it("isolates personal and org:* namespaces by default across list, search, and router", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);

		const personal = await saveWebMemoryFact(
			{
				content: "Project Phoenix personal checklist",
				category: "work",
				namespace: "personal",
			},
			fs,
		);
		const orgAcme = await saveWebMemoryFact(
			{
				content: "Project Phoenix org acme internal strategy",
				category: "work",
				namespace: "org:acme",
			},
			fs,
		);

		// Default listWebMemoryFacts returns ONLY personal facts
		const defaultListed = await listWebMemoryFacts(fs);
		expect(defaultListed.map((f) => f.id)).toEqual([personal.id]);
		const defaultObjListed = await listWebMemoryFacts();
		expect(defaultObjListed.map((f) => f.id)).toEqual([personal.id]);
		const explicitPersonalListed = await listWebMemoryFacts({
			namespace: "personal",
		});
		expect(explicitPersonalListed.map((f) => f.id)).toEqual([personal.id]);

		// Explicit org:acme list returns ONLY org:acme facts
		const orgListed = await listWebMemoryFacts({ namespace: "org:acme" });
		expect(orgListed.map((f) => f.id)).toEqual([orgAcme.id]);
		const orgListedWithFs = await listWebMemoryFacts(fs, {
			namespace: "org:acme",
		});
		expect(orgListedWithFs.map((f) => f.id)).toEqual([orgAcme.id]);

		// Invalid namespace fails closed
		await expect(
			listWebMemoryFacts({ namespace: "invalid-ns" }),
		).rejects.toThrow("invalid_memory_namespace");

		// Default searchWebMemoryFacts returns ONLY personal facts
		const defaultSearch = await searchWebMemoryFacts("Project Phoenix", 10, fs);
		expect(defaultSearch.map((f) => f.id)).toEqual([personal.id]);

		// Explicit org:acme search returns ONLY org:acme facts
		const orgSearch = await searchWebMemoryFacts("Project Phoenix", 10, fs, {
			namespace: "org:acme",
		});
		expect(orgSearch.map((f) => f.id)).toEqual([orgAcme.id]);

		// Router memory_get_all_facts & memory_search_facts default to personal
		const routerDefaultAll = (await routeCommand(
			"memory_get_all_facts",
		)) as Array<{ id: string; namespace: string }>;
		expect(routerDefaultAll.map((f) => f.id)).toEqual([personal.id]);

		const routerOrgAll = (await routeCommand("memory_get_all_facts", {
			namespace: "org:acme",
		})) as Array<{ id: string; namespace: string }>;
		expect(routerOrgAll.map((f) => f.id)).toEqual([orgAcme.id]);

		const routerDefaultSearch = (await routeCommand("memory_search_facts", {
			query: "Project Phoenix",
		})) as Array<{ id: string; namespace: string }>;
		expect(routerDefaultSearch.map((f) => f.id)).toEqual([personal.id]);

		const routerOrgSearch = (await routeCommand("memory_search_facts", {
			query: "Project Phoenix",
			namespace: "org:acme",
		})) as Array<{ id: string; namespace: string }>;
		expect(routerOrgSearch.map((f) => f.id)).toEqual([orgAcme.id]);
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

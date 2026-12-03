import type { ToolCall } from "../lib/types";

export const extractKioskToolFiles = (tool: ToolCall): string[] => {
	const found = new Set<string>();
	let knowledgeCount = 0;
	const addNormalized = (raw: string) => {
		const match = raw.match(/([a-zA-Z0-9_-]+\.md)\b/g);
		if (!match) return;
		for (const fileName of match) {
			if (/^AGENTS\.md$/i.test(fileName)) {
				found.add("AGENTS.md");
			} else if (/^jina\.md$/i.test(fileName)) {
				found.add("persona/jina.md");
			} else if (/^guest-memory\.md$/i.test(fileName)) {
				found.add("memory/guest-memory.md");
			} else if (/^response-rules\.md$/i.test(fileName)) {
				found.add("rules/response-rules.md");
			} else if (/^nextain-ir-public\.md$/i.test(fileName)) {
				found.add("slides/nextain-ir-public.md");
			} else if (!found.has(`knowledge/${fileName}`) && knowledgeCount < 2) {
				found.add(`knowledge/${fileName}`);
				knowledgeCount += 1;
			}
		}
	};
	if (typeof tool.output === "string" && tool.output) {
		addNormalized(tool.output);
	}
	if (tool.args && typeof tool.args.path === "string") {
		addNormalized(tool.args.path);
	}
	return Array.from(found);
};

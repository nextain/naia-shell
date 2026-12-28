import { describe, expect, it } from "vitest";
import { type NaiaTool, validateAppToolParameters } from "../app-registry";

describe("validateAppToolParameters schema constraints", () => {
	const boundedTool: NaiaTool = {
		name: "skill_word_read_table",
		description: "Read a table with bounded rows and mode",
		parameters: {
			type: "object",
			additionalProperties: false,
			required: ["mode"],
			properties: {
				mode: {
					type: "string",
					enum: ["preview", "full"],
				},
				query: {
					type: "string",
					minLength: 2,
					maxLength: 10,
				},
				maxRows: {
					type: "integer",
					minimum: 1,
					maximum: 500,
				},
				options: {
					type: "object",
					additionalProperties: false,
					properties: {
						offset: { type: "number", minimum: 0 },
					},
				},
			},
		},
	};

	it("accepts valid arguments within all schema constraints", () => {
		expect(
			validateAppToolParameters(boundedTool, {
				mode: "preview",
				query: "hello",
				maxRows: 50,
				options: { offset: 0 },
			}),
		).toBeNull();
	});

	it("enforces minimum and maximum bounds on numbers/integers", () => {
		expect(
			validateAppToolParameters(boundedTool, { mode: "preview", maxRows: 0 }),
		).toContain(">= 1");
		expect(
			validateAppToolParameters(boundedTool, {
				mode: "preview",
				maxRows: 100_000,
			}),
		).toContain("<= 500");
		expect(
			validateAppToolParameters(boundedTool, {
				mode: "preview",
				options: { offset: -1 },
			}),
		).toContain(">= 0");
	});

	it("enforces minLength and maxLength on strings", () => {
		expect(
			validateAppToolParameters(boundedTool, { mode: "preview", query: "a" }),
		).toContain("length >= 2");
		expect(
			validateAppToolParameters(boundedTool, {
				mode: "preview",
				query: "01234567890",
			}),
		).toContain("length <= 10");
	});

	it("enforces enum values", () => {
		expect(
			validateAppToolParameters(boundedTool, { mode: "dump_all" }),
		).toContain("enum");
	});

	it("enforces additionalProperties: false on root and nested objects", () => {
		expect(
			validateAppToolParameters(boundedTool, {
				mode: "preview",
				unexpectedKey: true,
			}),
		).toContain("Unknown tool argument: unexpectedKey");
		expect(
			validateAppToolParameters(boundedTool, {
				mode: "preview",
				options: { offset: 1, sneaky: "nope" },
			}),
		).toContain("Unknown tool argument: options.sneaky");
	});

	it("permits extra keys when additionalProperties is omitted", () => {
		const openTool: NaiaTool = {
			name: "skill_open_schema",
			description: "Open schema",
			parameters: {
				type: "object",
				properties: {
					limit: { type: "integer", maximum: 10 },
				},
			},
		};
		expect(
			validateAppToolParameters(openTool, { limit: 5, extra: "ok" }),
		).toBeNull();
		expect(
			validateAppToolParameters(openTool, { limit: 11, extra: "ok" }),
		).toContain("<= 10");
	});
});

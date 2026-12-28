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

	it("validates array items recursively", () => {
		const arrayTool: NaiaTool = {
			name: "skill_word_batch_rows",
			description: "Batch update rows",
			parameters: {
				type: "object",
				properties: {
					rows: {
						type: "array",
						items: {
							type: "object",
							additionalProperties: false,
							required: ["index"],
							properties: {
								index: { type: "integer", minimum: 0 },
							},
						},
					},
				},
			},
		};

		expect(
			validateAppToolParameters(arrayTool, {
				rows: [{ index: 0 }, { index: 2 }],
			}),
		).toBeNull();
		expect(
			validateAppToolParameters(arrayTool, {
				rows: [{ index: 0 }, { index: -1 }],
			}),
		).toContain("rows[1].index must be >= 0");
		expect(
			validateAppToolParameters(arrayTool, {
				rows: [{ index: 0, extra: true }],
			}),
		).toContain("Unknown tool argument: rows[0].extra");
	});

	it("enforces maximum nesting depth (> 16)", () => {
		let nestedSchema: Record<string, unknown> = { type: "string" };
		let nestedValue: unknown = "leaf";
		for (let i = 0; i < 18; i++) {
			nestedSchema = { type: "object", properties: { next: nestedSchema } };
			nestedValue = { next: nestedValue };
		}
		const deepTool: NaiaTool = {
			name: "skill_deep_nest",
			description: "Deeply nested schema",
			parameters: {
				type: "object",
				properties: {
					root: nestedSchema,
				},
			},
		};
		expect(
			validateAppToolParameters(deepTool, { root: nestedValue }),
		).toContain("exceeds maximum nesting depth");
	});

	it("rejects NaN and Infinity even when schema.type is omitted, while accepting -0", () => {
		const typelessRangeTool: NaiaTool = {
			name: "skill_typeless_range",
			description: "Numeric range without explicit type",
			parameters: {
				type: "object",
				properties: {
					value: { minimum: 0, maximum: 10 },
				},
			},
		};

		expect(
			validateAppToolParameters(typelessRangeTool, { value: Number.NaN }),
		).toContain("Invalid number for tool argument: value");
		expect(
			validateAppToolParameters(typelessRangeTool, {
				value: Number.POSITIVE_INFINITY,
			}),
		).toContain("Invalid number for tool argument: value");
		expect(
			validateAppToolParameters(typelessRangeTool, {
				value: Number.NEGATIVE_INFINITY,
			}),
		).toContain("Invalid number for tool argument: value");
		expect(validateAppToolParameters(typelessRangeTool, { value: -0 })).toBeNull();
		expect(
			validateAppToolParameters(boundedTool, {
				mode: "preview",
				options: { offset: -0 },
			}),
		).toBeNull();
	});

	it("safely handles __proto__ and constructor keys on open and strict schemas", () => {
		const openTool: NaiaTool = {
			name: "skill_open_proto",
			description: "Open schema",
			parameters: {
				type: "object",
				properties: {
					limit: { type: "integer", minimum: 1 },
				},
			},
		};
		const openArgs = JSON.parse(
			'{"__proto__":{"polluted":1},"constructor":"evil","limit":2}',
		) as Record<string, unknown>;
		expect(validateAppToolParameters(openTool, openArgs)).toBeNull();

		const strictProtoArgs = JSON.parse(
			'{"__proto__":{"polluted":1},"mode":"preview"}',
		) as Record<string, unknown>;
		expect(validateAppToolParameters(boundedTool, strictProtoArgs)).toContain(
			"Unknown tool argument: __proto__",
		);
		expect(
			validateAppToolParameters(boundedTool, {
				mode: "preview",
				constructor: "evil",
			}),
		).toContain("Unknown tool argument: constructor");
	});
});

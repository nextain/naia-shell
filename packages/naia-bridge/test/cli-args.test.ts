import { describe, expect, it } from "vitest";
import { parseArgs } from "../bin/naia-bridge.mjs";

describe("naia-bridge CLI parseArgs", () => {
	it("parses default options without arguments", () => {
		const opts = parseArgs([]);
		expect(opts.host).toBe("127.0.0.1");
		expect(opts.port).toBe(3940);
		expect(opts.printReadyJson).toBe(false);
	});

	it("ignores a leading 'start' subcommand for compatibility", () => {
		const optsOnlyStart = parseArgs(["start"]);
		expect(optsOnlyStart.host).toBe("127.0.0.1");
		expect(optsOnlyStart.port).toBe(3940);

		const optsWithFlags = parseArgs([
			"start",
			"--port",
			"0",
			"--print-ready-json",
			"--workspace-allow",
			"/tmp/demo",
		]);
		expect(optsWithFlags.port).toBe(0);
		expect(optsWithFlags.printReadyJson).toBe(true);
		expect(optsWithFlags.workspaceAllow).toEqual(["/tmp/demo"]);
	});

	it("rejects unknown arguments including non-leading 'start'", () => {
		expect(() => parseArgs(["--unknown-flag"])).toThrow(/Unknown argument/);
		expect(() => parseArgs(["--port", "0", "start"])).toThrow(/Unknown argument: start/);
	});
});

#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { AxStore, KbStore, McpProtocolServer, MemoryStore, SkillRouter } from "../dist/index.js";

function formatHelpText() {
	return [
		"Usage: naia-mcp [options]",
		"",
		"Options:",
		"  --state-dir <dir>            State directory path",
		"  --workspace-allow <dir>      Allowed workspace directory (repeatable)",
		"  --skill-dir, --skills-dir <dir>  Workspace-trust skill directory (repeatable)",
		"  --official-skill-dir <dir>   Official-trust skill directory (repeatable)",
		"  --external-skill-dir <dir>   External-trust skill directory (repeatable)",
		"  --default-namespace <name>   Default memory namespace (default: personal)",
		"  --allow-browser              Enable browser tools",
		"  -h, --help                   Show this help message and exit",
		"",
	].join("\n");
}

function parseArgs(argv) {
	const opts = {
		help: false,
		stateDir: "",
		workspaceAllow: [],
		skillRoots: [],
		defaultNamespace: "personal",
		allowBrowser: false,
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const next = argv[i + 1];
		switch (arg) {
			case "-h":
			case "--help":
				opts.help = true;
				break;
			case "--state-dir":
				if (next === undefined) throw new Error("--state-dir requires a value");
				opts.stateDir = next;
				i += 1;
				break;
			case "--workspace-allow":
				if (next === undefined) throw new Error("--workspace-allow requires a value");
				opts.workspaceAllow.push(next);
				i += 1;
				break;
			case "--skill-dir":
			case "--skills-dir":
				if (next === undefined) throw new Error(`${arg} requires a value`);
				opts.skillRoots.push({ dir: next, trustLevel: "workspace" });
				i += 1;
				break;
			case "--official-skill-dir":
				if (next === undefined) throw new Error("--official-skill-dir requires a value");
				opts.skillRoots.push({ dir: next, trustLevel: "official" });
				i += 1;
				break;
			case "--external-skill-dir":
				if (next === undefined) throw new Error("--external-skill-dir requires a value");
				opts.skillRoots.push({ dir: next, trustLevel: "external" });
				i += 1;
				break;
			case "--default-namespace":
				if (next === undefined) throw new Error("--default-namespace requires a value");
				opts.defaultNamespace = next;
				i += 1;
				break;
			case "--allow-browser":
				opts.allowBrowser = true;
				break;
			default:
				throw new Error(`Unknown argument: ${arg}`);
		}
	}

	if (!opts.stateDir) {
		const xdgState = process.env.XDG_STATE_HOME;
		opts.stateDir = xdgState
			? path.join(xdgState, "naia-mcp")
			: path.join(os.homedir(), ".local", "state", "naia-mcp");
	}
	return opts;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (opts.help) {
		process.stdout.write(formatHelpText());
		return;
	}
	const memoryStore = await MemoryStore.create({
		stateDir: opts.stateDir,
		defaultNamespace: opts.defaultNamespace,
	});
	const kbStore = new KbStore({
		workspaceAllow: opts.workspaceAllow,
	});
	const axStore = await AxStore.create({
		stateDir: opts.stateDir,
	});
	const skillRouter = new SkillRouter({
		skillRoots: opts.skillRoots,
	});

	const server = new McpProtocolServer({
		memoryStore,
		kbStore,
		axStore,
		skillRouter,
		defaultNamespace: opts.defaultNamespace,
		browser: { allowBrowser: opts.allowBrowser },
	});

	const rl = readline.createInterface({
		input: process.stdin,
		crlfDelay: Number.POSITIVE_INFINITY,
	});

	let queue = Promise.resolve();
	rl.on("line", (line) => {
		queue = queue.then(async () => {
			const response = await server.handleLine(line);
			if (response !== null) {
				process.stdout.write(`${response}\n`);
			}
		});
	});

	rl.on("close", () => {
		void queue.finally(() => {
			process.exit(0);
		});
	});
}

main().catch((err) => {
	process.stderr.write(`naia-mcp fatal: ${err instanceof Error ? err.message : String(err)}\n`);
	process.exit(1);
});

import { VIVARI_MOUNTS } from "./vivari-mount";
import { webAdkOpfsPath } from "./web-adk-path";
import type { WebFs } from "./web-fs";

export interface VivariGitDeps {
	fs: WebFs;
	cwd: string;
	fetchFn?: typeof fetch;
}

export interface VivariGitResult {
	output: string;
	isError?: boolean;
}

interface GitConfigFile {
	user?: { name?: string; email?: string };
	remotes?: Record<string, string>;
}

interface GitIndexEntry {
	sha: string;
	content: string;
}

interface GitCommitObj {
	sha: string;
	parent: string | null;
	message: string;
	author: string;
	timestamp: string;
	tree: Record<string, string>;
}

interface GitCommitsFile {
	refs: Record<string, string | null>;
	commits: Record<string, GitCommitObj>;
}

const TOKEN_STORAGE_KEY = "naia-vivari-git-token";
const memoryTokens = new Map<string, string>();

export function resetVivariGitTokensForTests(): void {
	memoryTokens.clear();
	try {
		if (typeof sessionStorage !== "undefined") {
			sessionStorage.removeItem(TOKEN_STORAGE_KEY);
		}
	} catch {
		// Ignore restricted sessionStorage
	}
}

function saveGitToken(repoKey: string, token: string): void {
	memoryTokens.set(repoKey, token);
	memoryTokens.set("__default__", token);
	try {
		if (typeof sessionStorage !== "undefined") {
			sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
		}
	} catch {
		// Ignore restricted sessionStorage
	}
}

function getGitToken(repoKey: string): string | null {
	const direct = memoryTokens.get(repoKey) ?? memoryTokens.get("__default__");
	if (direct) return direct;
	try {
		if (typeof sessionStorage !== "undefined") {
			const stored = sessionStorage.getItem(TOKEN_STORAGE_KEY);
			if (stored) return stored;
		}
	} catch {
		// Ignore restricted sessionStorage
	}
	return null;
}

function maskUrlCredentials(rawUrl: string): string {
	return rawUrl.replace(/\/\/([^/@]+)@/, "//***@");
}

function extractEmbeddedToken(rawUrl: string): string | null {
	try {
		const parsed = new URL(rawUrl);
		if (parsed.password) return decodeURIComponent(parsed.password);
		if (parsed.username && parsed.username !== "git" && parsed.username !== "x-access-token") {
			return decodeURIComponent(parsed.username);
		}
	} catch {
		// Not a valid URL
	}
	return null;
}

function parseGitHubRepoUrl(rawUrl: string): { owner: string; repo: string } | null {
	try {
		const parsed = new URL(rawUrl);
		if (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com") {
			return null;
		}
		const parts = parsed.pathname.replace(/^\/+|\/+$/g, "").split("/");
		if (parts.length < 2) return null;
		const owner = parts[0];
		const repo = parts[1].replace(/\.git$/i, "");
		if (!owner || !repo) return null;
		return { owner, repo };
	} catch {
		return null;
	}
}

function mapGuestDirToOpfs(guestDir: string): string | null {
	const clean = guestDir.replace(/\/+$/, "");
	for (const mount of VIVARI_MOUNTS) {
		if (clean === mount.guest) {
			return webAdkOpfsPath(mount.hostRelative);
		}
		if (clean.startsWith(`${mount.guest}/`)) {
			const rest = clean.slice(mount.guest.length + 1);
			return webAdkOpfsPath(`${mount.hostRelative}/${rest}`);
		}
	}
	return null;
}

async function sha1Hex(text: string): Promise<string> {
	const data = new TextEncoder().encode(text);
	const digest = await crypto.subtle.digest("SHA-1", data);
	return Array.from(new Uint8Array(digest), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
}

function tokenizeArgs(input: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let quote: '"' | "'" | null = null;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (quote) {
			if (ch === quote) {
				quote = null;
			} else if (ch === "\\" && quote === '"' && i + 1 < input.length) {
				current += input[++i];
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (current.length > 0) {
				tokens.push(current);
				current = "";
			}
			continue;
		}
		current += ch;
	}
	if (current.length > 0) tokens.push(current);
	return tokens;
}

async function listWorkingFiles(
	fs: WebFs,
	repoOpfsRoot: string,
): Promise<Map<string, string>> {
	const result = new Map<string, string>();
	const walk = async (dir: string, relPrefix: string): Promise<void> => {
		const entries = (await fs.listEntries?.(dir)) ?? [];
		for (const name of entries) {
			if (name === ".git" || name === "node_modules") continue;
			const full = `${dir}/${name}`;
			const rel = relPrefix ? `${relPrefix}/${name}` : name;
			const text = await fs.readText(full);
			if (text !== null) {
				result.set(rel, text);
			} else {
				await walk(full, rel);
			}
		}
	};
	if (await fs.exists(repoOpfsRoot)) {
		await walk(repoOpfsRoot, "");
	}
	return result;
}

async function readJson<T>(fs: WebFs, path: string, fallback: T): Promise<T> {
	const raw = await fs.readText(path);
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

async function getCurrentBranch(fs: WebFs, repoOpfs: string): Promise<string> {
	const head = (await fs.readText(`${repoOpfs}/.git/HEAD`))?.trim() ?? "";
	const match = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
	return match ? match[1] : "main";
}

async function getHeadCommit(
	fs: WebFs,
	repoOpfs: string,
	commitsFile: GitCommitsFile,
): Promise<{ branch: string; commit: GitCommitObj | null }> {
	const branch = await getCurrentBranch(fs, repoOpfs);
	const sha = commitsFile.refs[branch] ?? null;
	const commit = sha ? (commitsFile.commits[sha] ?? null) : null;
	return { branch, commit };
}

async function ensureRepoInitialized(
	fs: WebFs,
	repoOpfs: string,
): Promise<boolean> {
	return fs.exists(`${repoOpfs}/.git/HEAD`);
}

function encodeBase64Utf8(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin);
}

function decodeBase64Utf8(b64: string): string {
	const bin = atob(b64.replace(/\s+/g, ""));
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return new TextDecoder().decode(bytes);
}

function buildUnifiedLineDiff(path: string, oldText: string, newText: string): string {
	const oldLines = oldText.split(/\r?\n/);
	const newLines = newText.split(/\r?\n/);
	const out = [`--- a/${path}`, `+++ b/${path}`];
	const maxLen = Math.max(oldLines.length, newLines.length);
	for (let i = 0; i < maxLen; i++) {
		const a = oldLines[i];
		const b = newLines[i];
		if (a === b) continue;
		if (a !== undefined) out.push(`-${a}`);
		if (b !== undefined) out.push(`+${b}`);
	}
	return out.join("\n");
}

export async function runVivariGitCommand(
	argsStr: string,
	deps: VivariGitDeps,
): Promise<VivariGitResult> {
	const { fs, cwd } = deps;
	const fetchFn = deps.fetchFn ?? fetch;
	const args = tokenizeArgs(argsStr);
	const sub = args[0]?.toLowerCase() ?? "";

	if (!sub || sub === "help" || sub === "--help") {
		return {
			output: [
				"git commands:",
				"  git init",
				"  git config <user.name|user.email|github.token> [value]",
				"  git status",
				"  git add <.|path...>",
				"  git diff [path]",
				'  git commit -m "<message>"',
				"  git log [-n N] [--oneline]",
				"  git branch [name]",
				"  git checkout [-b] <branch>",
				"  git remote [-v] | add <name> <url> | set-url <name> <url>",
				"  git clone <https://github.com/owner/repo[.git]> [dir]",
				"  git push [remote] [branch]",
				"  git pull [remote] [branch]",
			].join("\n"),
		};
	}

	const repoOpfs = mapGuestDirToOpfs(cwd);
	if (!repoOpfs) {
		return {
			output:
				"git: run inside /workspace/docs or /workspace/vibe (e.g. 'cd /workspace/vibe').",
			isError: true,
		};
	}

	if (sub === "clone") {
		const rawUrl = args[1];
		if (!rawUrl) {
			return { output: "Usage: git clone <https://github.com/owner/repo> [dir]", isError: true };
		}
		const parsed = parseGitHubRepoUrl(rawUrl);
		if (!parsed) {
			return {
				output: "git clone: only HTTPS GitHub URLs (https://github.com/owner/repo) are supported in browser.",
				isError: true,
			};
		}
		const dirName = (args[2] || parsed.repo).replace(/^\/+|\/+$/g, "");
		const targetOpfs = `${repoOpfs}/${dirName}`;
		const token = extractEmbeddedToken(rawUrl) ?? getGitToken(targetOpfs);
		const headers: Record<string, string> = {
			Accept: "application/vnd.github+json",
		};
		if (token) headers.Authorization = `Bearer ${token}`;

		const repoResp = await fetchFn(
			`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`,
			{ headers },
		);
		if (!repoResp.ok) {
			return {
				output: `git clone: failed to fetch repo metadata (HTTP ${repoResp.status})`,
				isError: true,
			};
		}
		const repoData = (await repoResp.json()) as { default_branch?: string };
		const branch = repoData.default_branch || "main";

		const refResp = await fetchFn(
			`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/ref/heads/${encodeURIComponent(branch)}`,
			{ headers },
		);
		if (!refResp.ok) {
			return {
				output: `git clone: failed to fetch branch '${branch}' (HTTP ${refResp.status})`,
				isError: true,
			};
		}
		const refData = (await refResp.json()) as { object?: { sha?: string } };
		const headSha = refData.object?.sha;
		if (!headSha) {
			return { output: "git clone: could not resolve HEAD commit SHA", isError: true };
		}

		const treeResp = await fetchFn(
			`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/trees/${headSha}?recursive=1`,
			{ headers },
		);
		if (!treeResp.ok) {
			return {
				output: `git clone: failed to fetch repository tree (HTTP ${treeResp.status})`,
				isError: true,
			};
		}
		const treeData = (await treeResp.json()) as {
			tree?: Array<{ path: string; type: string; sha: string }>;
		};
		const blobs = (treeData.tree ?? []).filter((item) => item.type === "blob");
		const treeMap: Record<string, string> = {};
		for (const item of blobs) {
			const blobResp = await fetchFn(
				`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/blobs/${item.sha}`,
				{ headers },
			);
			if (!blobResp.ok) continue;
			const blobData = (await blobResp.json()) as {
				content?: string;
				encoding?: string;
			};
			const text =
				blobData.encoding === "base64" && typeof blobData.content === "string"
					? decodeBase64Utf8(blobData.content)
					: (blobData.content ?? "");
			await fs.writeBytes(`${targetOpfs}/${item.path}`, text);
			treeMap[item.path] = text;
		}

		const sanitizedRemote = `https://github.com/${parsed.owner}/${parsed.repo}.git`;
		await fs.writeBytes(`${targetOpfs}/.git/HEAD`, `ref: refs/heads/${branch}`);
		await fs.writeBytes(
			`${targetOpfs}/.git/config.json`,
			JSON.stringify({ remotes: { origin: sanitizedRemote } }, null, 2),
		);
		await fs.writeBytes(`${targetOpfs}/.git/index.json`, JSON.stringify({}));
		const commitsFile: GitCommitsFile = {
			refs: { [branch]: headSha },
			commits: {
				[headSha]: {
					sha: headSha,
					parent: null,
					message: `Cloned from ${parsed.owner}/${parsed.repo}@${branch}`,
					author: "remote",
					timestamp: new Date().toISOString(),
					tree: treeMap,
				},
			},
		};
		await fs.writeBytes(
			`${targetOpfs}/.git/commits.json`,
			JSON.stringify(commitsFile, null, 2),
		);
		return {
			output: `Cloned ${parsed.owner}/${parsed.repo} (${branch}, ${Object.keys(treeMap).length} file(s)) into ${cwd}/${dirName}`,
		};
	}

	if (sub === "init") {
		await fs.ensureDir(`${repoOpfs}/.git`);
		if (!(await fs.exists(`${repoOpfs}/.git/HEAD`))) {
			await fs.writeBytes(`${repoOpfs}/.git/HEAD`, "ref: refs/heads/main");
		}
		if (!(await fs.exists(`${repoOpfs}/.git/config.json`))) {
			await fs.writeBytes(`${repoOpfs}/.git/config.json`, JSON.stringify({}, null, 2));
		}
		if (!(await fs.exists(`${repoOpfs}/.git/index.json`))) {
			await fs.writeBytes(`${repoOpfs}/.git/index.json`, JSON.stringify({}, null, 2));
		}
		if (!(await fs.exists(`${repoOpfs}/.git/commits.json`))) {
			await fs.writeBytes(
				`${repoOpfs}/.git/commits.json`,
				JSON.stringify({ refs: { main: null }, commits: {} } satisfies GitCommitsFile, null, 2),
			);
		}
		return { output: `Initialized empty Git repository in ${cwd}/.git/` };
	}

	if (sub === "config") {
		const key = args[1];
		const value = args.slice(2).join(" ");
		if (!key) {
			return { output: "Usage: git config <key> [value]", isError: true };
		}
		if (key === "github.token") {
			if (value) {
				saveGitToken(repoOpfs, value);
				return {
					output: "Configured github.token in session memory (never saved to .git/config.json).",
				};
			}
			const hasToken = Boolean(getGitToken(repoOpfs));
			return {
				output: hasToken
					? "github.token is set (redacted)"
					: "github.token is not set",
			};
		}
		if (!(await ensureRepoInitialized(fs, repoOpfs))) {
			return { output: "fatal: not a git repository (run 'git init' first)", isError: true };
		}
		const cfg = await readJson<GitConfigFile>(fs, `${repoOpfs}/.git/config.json`, {});
		if (key === "user.name") {
			if (!value) return { output: cfg.user?.name ?? "" };
			cfg.user = { ...cfg.user, name: value };
		} else if (key === "user.email") {
			if (!value) return { output: cfg.user?.email ?? "" };
			cfg.user = { ...cfg.user, email: value };
		} else {
			return { output: `Unsupported config key: ${key}`, isError: true };
		}
		await fs.writeBytes(`${repoOpfs}/.git/config.json`, JSON.stringify(cfg, null, 2));
		return { output: `Set ${key} = ${value}` };
	}

	if (!(await ensureRepoInitialized(fs, repoOpfs))) {
		return { output: "fatal: not a git repository (run 'git init' first)", isError: true };
	}

	const cfg = await readJson<GitConfigFile>(fs, `${repoOpfs}/.git/config.json`, {});
	const index = await readJson<Record<string, GitIndexEntry>>(fs, `${repoOpfs}/.git/index.json`, {});
	const commitsFile = await readJson<GitCommitsFile>(fs, `${repoOpfs}/.git/commits.json`, {
		refs: { main: null },
		commits: {},
	});
	const { branch, commit: headCommit } = await getHeadCommit(fs, repoOpfs, commitsFile);
	const headTree = headCommit?.tree ?? {};

	if (sub === "status") {
		const workFiles = await listWorkingFiles(fs, repoOpfs);
		const staged: string[] = [];
		const modified: string[] = [];
		const deleted: string[] = [];
		const untracked: string[] = [];

		for (const [path, entry] of Object.entries(index)) {
			if (headTree[path] !== entry.content) {
				staged.push(path);
			}
		}
		for (const [path, content] of workFiles.entries()) {
			const stagedEntry = index[path];
			if (stagedEntry) {
				if (stagedEntry.content !== content) modified.push(path);
			} else if (path in headTree) {
				if (headTree[path] !== content) modified.push(path);
			} else {
				untracked.push(path);
			}
		}
		for (const path of Object.keys(headTree)) {
			if (!workFiles.has(path)) deleted.push(path);
		}

		const lines = [`On branch ${branch}`];
		if (staged.length > 0) {
			lines.push("Changes to be committed:");
			for (const p of staged.sort()) lines.push(`  staged:   ${p}`);
		}
		if (modified.length > 0) {
			lines.push("Changes not staged for commit:");
			for (const p of modified.sort()) lines.push(`  modified: ${p}`);
		}
		if (deleted.length > 0) {
			lines.push("Deleted files:");
			for (const p of deleted.sort()) lines.push(`  deleted:  ${p}`);
		}
		if (untracked.length > 0) {
			lines.push("Untracked files:");
			for (const p of untracked.sort()) lines.push(`  ${p}`);
		}
		if (
			staged.length === 0 &&
			modified.length === 0 &&
			deleted.length === 0 &&
			untracked.length === 0
		) {
			lines.push("nothing to commit, working tree clean");
		}
		return { output: lines.join("\n") };
	}

	if (sub === "add") {
		const targets = args.slice(1);
		if (targets.length === 0) {
			return { output: "Usage: git add <.|path...>", isError: true };
		}
		const workFiles = await listWorkingFiles(fs, repoOpfs);
		let addedCount = 0;
		if (targets.includes(".") || targets.includes("-A") || targets.includes("--all")) {
			for (const [path, content] of workFiles.entries()) {
				index[path] = { sha: await sha1Hex(content), content };
				addedCount += 1;
			}
			for (const path of Object.keys(index)) {
				if (!workFiles.has(path)) {
					delete index[path];
				}
			}
		} else {
			for (const rawTarget of targets) {
				const rel = rawTarget.replace(/^\.\//, "");
				const content = workFiles.get(rel);
				if (content === undefined) {
					return { output: `fatal: pathspec '${rawTarget}' did not match any files`, isError: true };
				}
				index[rel] = { sha: await sha1Hex(content), content };
				addedCount += 1;
			}
		}
		await fs.writeBytes(`${repoOpfs}/.git/index.json`, JSON.stringify(index, null, 2));
		return { output: `Staged ${addedCount} file(s).` };
	}

	if (sub === "diff") {
		const target = args[1]?.replace(/^\.\//, "");
		const workFiles = await listWorkingFiles(fs, repoOpfs);
		const allPaths = new Set([...Object.keys(headTree), ...workFiles.keys()]);
		const diffs: string[] = [];
		for (const p of [...allPaths].sort()) {
			if (target && p !== target) continue;
			const oldText = headTree[p] ?? "";
			const newText = workFiles.get(p) ?? "";
			if (oldText !== newText) {
				diffs.push(buildUnifiedLineDiff(p, oldText, newText));
			}
		}
		return { output: diffs.length > 0 ? diffs.join("\n\n") : "(no differences)" };
	}

	if (sub === "commit") {
		const mIdx = args.indexOf("-m");
		const message = mIdx !== -1 ? args[mIdx + 1] : "";
		if (!message) {
			return { output: 'Usage: git commit -m "<message>"', isError: true };
		}
		const nextTree: Record<string, string> = { ...headTree };
		let changed = false;
		for (const [path, entry] of Object.entries(index)) {
			if (nextTree[path] !== entry.content) {
				nextTree[path] = entry.content;
				changed = true;
			}
		}
		if (!changed && Object.keys(index).length === 0) {
			return { output: "nothing to commit (use 'git add .' first)", isError: true };
		}
		const authorName = cfg.user?.name || "Naia User";
		const authorEmail = cfg.user?.email || "user@naia.land";
		const author = `${authorName} <${authorEmail}>`;
		const timestamp = new Date().toISOString();
		const parent = headCommit?.sha ?? null;
		const sha = await sha1Hex(
			JSON.stringify({ parent, message, author, timestamp, tree: nextTree }),
		);
		commitsFile.commits[sha] = {
			sha,
			parent,
			message,
			author,
			timestamp,
			tree: nextTree,
		};
		commitsFile.refs[branch] = sha;
		await fs.writeBytes(
			`${repoOpfs}/.git/commits.json`,
			JSON.stringify(commitsFile, null, 2),
		);
		return { output: `[${branch} ${sha.slice(0, 7)}] ${message}` };
	}

	if (sub === "log") {
		const oneline = args.includes("--oneline");
		let limit = 20;
		const nIdx = args.indexOf("-n");
		if (nIdx !== -1 && args[nIdx + 1]) {
			const parsed = Number.parseInt(args[nIdx + 1], 10);
			if (Number.isFinite(parsed) && parsed > 0) limit = parsed;
		}
		const lines: string[] = [];
		let cur = headCommit;
		let count = 0;
		while (cur && count < limit) {
			if (oneline) {
				lines.push(`${cur.sha.slice(0, 7)} ${cur.message}`);
			} else {
				lines.push(
					`commit ${cur.sha}\nAuthor: ${cur.author}\nDate:   ${cur.timestamp}\n\n    ${cur.message}\n`,
				);
			}
			cur = cur.parent ? (commitsFile.commits[cur.parent] ?? null) : null;
			count += 1;
		}
		return { output: lines.length > 0 ? lines.join("\n") : "(no commits yet)" };
	}

	if (sub === "branch") {
		const newName = args[1];
		if (!newName) {
			const names = Object.keys(commitsFile.refs).sort();
			return {
				output: names
					.map((name) => `${name === branch ? "* " : "  "}${name}`)
					.join("\n"),
			};
		}
		if (newName in commitsFile.refs) {
			return { output: `fatal: a branch named '${newName}' already exists`, isError: true };
		}
		commitsFile.refs[newName] = commitsFile.refs[branch] ?? null;
		await fs.writeBytes(
			`${repoOpfs}/.git/commits.json`,
			JSON.stringify(commitsFile, null, 2),
		);
		return { output: `Created branch '${newName}'` };
	}

	if (sub === "checkout") {
		let createNew = false;
		let force = false;
		let targetBranch: string | undefined;
		for (let i = 1; i < args.length; i += 1) {
			const arg = args[i];
			if (arg === "-b") createNew = true;
			else if (arg === "-f" || arg === "--force") force = true;
			else if (!targetBranch) targetBranch = arg;
		}
		if (!targetBranch) {
			return { output: "Usage: git checkout [-b] [-f|--force] <branch>", isError: true };
		}
		if (createNew) {
			if (targetBranch in commitsFile.refs) {
				return { output: `fatal: a branch named '${targetBranch}' already exists`, isError: true };
			}
			commitsFile.refs[targetBranch] = commitsFile.refs[branch] ?? null;
			await fs.writeBytes(
				`${repoOpfs}/.git/commits.json`,
				JSON.stringify(commitsFile, null, 2),
			);
			await fs.writeBytes(`${repoOpfs}/.git/HEAD`, `ref: refs/heads/${targetBranch}`);
			return { output: `Switched to a new branch '${targetBranch}'` };
		}
		if (!(targetBranch in commitsFile.refs)) {
			return { output: `error: pathspec '${targetBranch}' did not match any branch`, isError: true };
		}
		const currentFiles = await listWorkingFiles(fs, repoOpfs);
		if (!force) {
			const dirtyFiles = new Set<string>();
			for (const [path, entry] of Object.entries(index)) {
				if (headTree[path] !== entry.content) dirtyFiles.add(path);
			}
			for (const [path, content] of currentFiles.entries()) {
				const stagedEntry = index[path];
				if (stagedEntry) {
					if (stagedEntry.content !== content) dirtyFiles.add(path);
				} else if (path in headTree && headTree[path] !== content) {
					dirtyFiles.add(path);
				}
			}
			for (const path of Object.keys(headTree)) {
				if (!currentFiles.has(path)) dirtyFiles.add(path);
			}
			if (dirtyFiles.size > 0) {
				const list = [...dirtyFiles].sort().map((p) => `  ${p}`).join("\n");
				return {
					output: `error: Your local changes to the following files would be overwritten by checkout:\n${list}\nPlease commit your changes or use 'git checkout --force ${targetBranch}' to discard them.`,
					isError: true,
				};
			}
		}
		const targetSha = commitsFile.refs[targetBranch];
		const targetTree = targetSha ? (commitsFile.commits[targetSha]?.tree ?? {}) : {};
		for (const existingPath of currentFiles.keys()) {
			if (!(existingPath in targetTree)) {
				await fs.removeFile?.(`${repoOpfs}/${existingPath}`);
			}
		}
		const nextIndex: Record<string, GitIndexEntry> = {};
		for (const [filePath, content] of Object.entries(targetTree)) {
			await fs.writeBytes(`${repoOpfs}/${filePath}`, content);
			nextIndex[filePath] = { sha: await sha1Hex(content), content };
		}
		await fs.writeBytes(`${repoOpfs}/.git/index.json`, JSON.stringify(nextIndex, null, 2));
		await fs.writeBytes(`${repoOpfs}/.git/HEAD`, `ref: refs/heads/${targetBranch}`);
		return { output: `Switched to branch '${targetBranch}'` };
	}

	if (sub === "remote") {
		const remotes = cfg.remotes ?? {};
		const action = args[1];
		if (!action || action === "-v") {
			const entries = Object.entries(remotes);
			if (entries.length === 0) return { output: "(no remotes configured)" };
			if (action === "-v") {
				return {
					output: entries
						.flatMap(([name, url]) => {
							const safe = maskUrlCredentials(url);
							return [`${name}\t${safe} (fetch)`, `${name}\t${safe} (push)`];
						})
						.join("\n"),
				};
			}
			return { output: entries.map(([name]) => name).join("\n") };
		}
		if (action === "add" || action === "set-url") {
			const name = args[2];
			const url = args[3];
			if (!name || !url) {
				return { output: `Usage: git remote ${action} <name> <url>`, isError: true };
			}
			cfg.remotes = { ...remotes, [name]: url };
			await fs.writeBytes(`${repoOpfs}/.git/config.json`, JSON.stringify(cfg, null, 2));
			return { output: `Remote '${name}' set to ${maskUrlCredentials(url)}` };
		}
		return { output: `Unknown remote subcommand: ${action}`, isError: true };
	}

	if (sub === "push") {
		const remoteName = args[1] || "origin";
		const targetBranch = args[2] || branch;
		const remoteUrl = cfg.remotes?.[remoteName];
		if (!remoteUrl) {
			return {
				output: `git push: remote '${remoteName}' not found. Run: git remote add origin https://github.com/<owner>/<repo>.git`,
				isError: true,
			};
		}
		const parsed = parseGitHubRepoUrl(remoteUrl);
		if (!parsed) {
			return {
				output: "git push: only HTTPS GitHub remotes are supported in browser.",
				isError: true,
			};
		}
		const token = getGitToken(repoOpfs) ?? extractEmbeddedToken(remoteUrl);
		if (!token) {
			return {
				output:
					"git push: missing GitHub token. Run: git config github.token <YOUR_PAT>",
				isError: true,
			};
		}
		if (!headCommit) {
			return { output: "git push: no local commits to push.", isError: true };
		}
		const apiBase = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}`;
		const headers: Record<string, string> = {
			Accept: "application/vnd.github+json",
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		let remoteParentSha: string | null = null;
		const refResp = await fetchFn(
			`${apiBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`,
			{ headers },
		);
		if (refResp.ok) {
			const refJson = (await refResp.json()) as { object?: { sha?: string } };
			remoteParentSha = refJson.object?.sha ?? null;
		}

		const treeEntries: Array<{
			path: string;
			mode: string;
			type: string;
			sha: string;
		}> = [];
		for (const [filePath, content] of Object.entries(headCommit.tree)) {
			const blobResp = await fetchFn(`${apiBase}/git/blobs`, {
				method: "POST",
				headers,
				body: JSON.stringify({
					content: encodeBase64Utf8(content),
					encoding: "base64",
				}),
			});
			if (!blobResp.ok) {
				return {
					output: `git push: failed to upload blob '${filePath}' (HTTP ${blobResp.status})`,
					isError: true,
				};
			}
			const blobJson = (await blobResp.json()) as { sha: string };
			treeEntries.push({
				path: filePath,
				mode: "100644",
				type: "blob",
				sha: blobJson.sha,
			});
		}

		const treeResp = await fetchFn(`${apiBase}/git/trees`, {
			method: "POST",
			headers,
			body: JSON.stringify({ tree: treeEntries }),
		});
		if (!treeResp.ok) {
			return {
				output: `git push: failed to create git tree (HTTP ${treeResp.status})`,
				isError: true,
			};
		}
		const treeJson = (await treeResp.json()) as { sha: string };

		const commitResp = await fetchFn(`${apiBase}/git/commits`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				message: headCommit.message,
				tree: treeJson.sha,
				parents: remoteParentSha ? [remoteParentSha] : [],
			}),
		});
		if (!commitResp.ok) {
			return {
				output: `git push: failed to create remote commit (HTTP ${commitResp.status})`,
				isError: true,
			};
		}
		const commitJson = (await commitResp.json()) as { sha: string };

		const updateResp = remoteParentSha
			? await fetchFn(
					`${apiBase}/git/refs/heads/${encodeURIComponent(targetBranch)}`,
					{
						method: "PATCH",
						headers,
						body: JSON.stringify({ sha: commitJson.sha, force: false }),
					},
				)
			: await fetchFn(`${apiBase}/git/refs`, {
					method: "POST",
					headers,
					body: JSON.stringify({
						ref: `refs/heads/${targetBranch}`,
						sha: commitJson.sha,
					}),
				});
		if (!updateResp.ok) {
			return {
				output: `git push: failed to update ref '${targetBranch}' (HTTP ${updateResp.status})`,
				isError: true,
			};
		}
		return {
			output: `Pushed ${branch} -> ${remoteName}/${targetBranch} (${commitJson.sha.slice(0, 7)})`,
		};
	}

	if (sub === "pull") {
		const remoteName = args[1] || "origin";
		const targetBranch = args[2] || branch;
		const remoteUrl = cfg.remotes?.[remoteName];
		if (!remoteUrl) {
			return { output: `git pull: remote '${remoteName}' not found.`, isError: true };
		}
		const parsed = parseGitHubRepoUrl(remoteUrl);
		if (!parsed) {
			return {
				output: "git pull: only HTTPS GitHub remotes are supported in browser.",
				isError: true,
			};
		}
		const token = getGitToken(repoOpfs) ?? extractEmbeddedToken(remoteUrl);
		const headers: Record<string, string> = {
			Accept: "application/vnd.github+json",
		};
		if (token) headers.Authorization = `Bearer ${token}`;

		const apiBase = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}`;
		const refResp = await fetchFn(
			`${apiBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`,
			{ headers },
		);
		if (!refResp.ok) {
			return {
				output: `git pull: failed to fetch ref '${targetBranch}' (HTTP ${refResp.status})`,
				isError: true,
			};
		}
		const refJson = (await refResp.json()) as { object?: { sha?: string } };
		const remoteSha = refJson.object?.sha;
		if (!remoteSha) {
			return { output: "git pull: remote ref returned no SHA", isError: true };
		}
		const treeResp = await fetchFn(
			`${apiBase}/git/trees/${remoteSha}?recursive=1`,
			{ headers },
		);
		if (!treeResp.ok) {
			return {
				output: `git pull: failed to fetch tree (HTTP ${treeResp.status})`,
				isError: true,
			};
		}
		const treeJson = (await treeResp.json()) as {
			tree?: Array<{ path: string; type: string; sha: string }>;
		};
		const blobs = (treeJson.tree ?? []).filter((item) => item.type === "blob");
		const nextTree: Record<string, string> = {};
		for (const item of blobs) {
			const blobResp = await fetchFn(`${apiBase}/git/blobs/${item.sha}`, {
				headers,
			});
			if (!blobResp.ok) continue;
			const blobJson = (await blobResp.json()) as {
				content?: string;
				encoding?: string;
			};
			const text =
				blobJson.encoding === "base64" && typeof blobJson.content === "string"
					? decodeBase64Utf8(blobJson.content)
					: (blobJson.content ?? "");
			await fs.writeBytes(`${repoOpfs}/${item.path}`, text);
			nextTree[item.path] = text;
		}
		commitsFile.commits[remoteSha] = {
			sha: remoteSha,
			parent: headCommit?.sha ?? null,
			message: `Pulled ${remoteName}/${targetBranch}`,
			author: "remote",
			timestamp: new Date().toISOString(),
			tree: nextTree,
		};
		commitsFile.refs[branch] = remoteSha;
		await fs.writeBytes(
			`${repoOpfs}/.git/commits.json`,
			JSON.stringify(commitsFile, null, 2),
		);
		return {
			output: `Pulled ${remoteName}/${targetBranch} (${remoteSha.slice(0, 7)}, ${Object.keys(nextTree).length} file(s)).`,
		};
	}

	return {
		output: `git: '${sub}' is not a supported git command. Run 'git help'.`,
		isError: true,
	};
}

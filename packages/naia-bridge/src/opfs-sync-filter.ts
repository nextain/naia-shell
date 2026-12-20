import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
export function validateSyncRelPath(relPath: string): boolean {
 return typeof relPath === "string" && relPath.length > 0 && !/^(?:\/|[a-z]:)/i.test(relPath) && !/[\\\x00-\x1f\x7f\u200e-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(relPath) && !/%(?:2e|2f|5c)/i.test(relPath) && !relPath.split("/").some(p => !p || p === "." || p === "..");
}
export function parseNaiaSyncIgnore(content: string): string[] { return content.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith("#")); }
function matches(pattern: string, value: string): boolean {
 const anchored = pattern.startsWith("/") || pattern.replace(/\/$/, "").includes("/");
 pattern = pattern.replace(/^\//, "").replace(/\/$/, "/**");
 let re = "";
 for (let i = 0; i < pattern.length; i++) {
  const c = pattern[i];
  if (c === "*") { if (pattern[i + 1] === "*") { i++; if (pattern[i + 1] === "/") { i++; re += "(?:.*/)?"; } else re += ".*"; } else re += "[^/]*"; }
  else re += c.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
 }
 return new RegExp((anchored ? "^" : "(?:^|/)") + re + "(?:$|/)").test(value);
}
export function evaluateSyncFileExclusion(relPath: string, options: { ignorePatterns?: string[]; isSymlink?: boolean } = {}): { excluded: boolean; reason?: string } {
 if (!validateSyncRelPath(relPath)) return { excluded: true, reason: "invalid_path" };
 if (options.isSymlink) return { excluded: true, reason: "symlink" };
 const parts = relPath.toLowerCase().split("/");
 if (parts.includes(".naia-sync-staging")) return { excluded: true, reason: "secret" };
 const secret = parts.some(p => /^(?:\.env(?:\..*)?|.*\.env|\.netrc|\.npmrc|\.pypirc|\.pgpass|credentials\.json|service-account.*\.json|keys|\.ssh|\.gnupg|\.aws|\.git|\.naia-sync-txn|\.naia-sync-blobs|\.naia-sync-manifests|\.naia-sync-meta\.json|identity\.json|pairings\.json|runtime\.json|daemon\.lock|audit\.jsonl|audit-.*\.jsonl|id_rsa.*|id_ed25519.*)$/.test(p) || /\.(?:pem|key|p12|pfx|jks)$/.test(p) || /token|secret/.test(p));
 if (secret) return { excluded: true, reason: "secret" };
 let excluded = parts.includes("node_modules");
 let reason = excluded ? "default_excluded" : undefined;
 for (const rule of options.ignorePatterns ?? []) { const negated = rule.startsWith("!"); const pattern = negated ? rule.slice(1) : rule; if (pattern && matches(pattern, relPath)) { excluded = !negated; reason = excluded ? "ignore_pattern" : undefined; } }
 return excluded ? { excluded, reason } : { excluded: false };
}
export async function assertSafeWorkspaceFilePath(workspaceRoot: string, relPath: string, options: { allowMissingTail?: boolean } = {}): Promise<string> {
 if (!validateSyncRelPath(relPath)) throw new Error("invalid_path");
 const root = await realpath(workspaceRoot);
 let current = root, existing = root, missing = false;
 for (const part of relPath.split("/")) {
  current = path.join(current, part);
  if (missing) continue;
  try { if ((await lstat(current)).isSymbolicLink()) throw new Error("symlink"); existing = current; }
  catch (error) { if (options.allowMissingTail && (error as NodeJS.ErrnoException).code === "ENOENT") missing = true; else throw error; }
 }
 const resolved = await realpath(existing);
 const relative = path.relative(root, resolved);
 if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error("outside_workspace");
 return current;
}

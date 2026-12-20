import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyControlSecurityHeaders } from "./control-auth.js";
import { validateHostHeader } from "./security.js";

const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../ui");
const assets: Record<string, [string, string]> = {
  "/ui": ["index.html", "text/html; charset=utf-8"],
  "/ui/": ["index.html", "text/html; charset=utf-8"],
  "/ui/index.html": ["index.html", "text/html; charset=utf-8"],
  "/ui/tokens.css": ["tokens.css", "text/css; charset=utf-8"],
  "/ui/app.css": ["app.css", "text/css; charset=utf-8"],
  "/ui/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/ui/brand-logo.svg": ["brand-logo.svg", "image/svg+xml"],
};

export function createUiAssetsHandler(opts: { getBoundPort(): number }) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    applyControlSecurityHeaders(res, { isUi: true });
    res.setHeader("Cache-Control", "no-cache");
    const fail = (status: number, error: string) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error }));
    };
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return fail(403, "loopback_only");
    if (!validateHostHeader(req.headers.host, "127.0.0.1", opts.getBoundPort())) return fail(403, "invalid_host");
    const raw = req.url ?? "";
    const query = raw.indexOf("?");
    if ([...new URLSearchParams(query < 0 ? "" : raw.slice(query + 1)).keys()].some(key => /^(token|code)$/i.test(key))) return fail(401, "query_token_forbidden");
    if (req.headers.authorization !== undefined) return fail(403, "wrong_auth_plane");
    if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "method_not_allowed");
    const pathname = query < 0 ? raw : raw.slice(0, query);
    const asset = Object.hasOwn(assets, pathname) ? assets[pathname] : undefined;
    if (!asset) return fail(404, "not_found");
    let content: Buffer;
    try { content = await readFile(path.join(uiDir, asset[0])); } catch { return fail(404, "not_found"); }
    res.writeHead(200, { "Content-Type": asset[1], "Content-Length": content.length });
    res.end(req.method === "HEAD" ? undefined : content);
  };
}

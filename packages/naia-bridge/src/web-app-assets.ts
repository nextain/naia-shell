import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { isLoopbackRemoteAddress, validateHostHeader } from "./security.js";

export interface WebAppAssetsHandlerOptions {
	webDistDir: string;
	getBoundPort(): number;
}

const WEB_APP_CSP =
	"default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* http://localhost:* ws://localhost:* https: wss:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'";

const EMBEDDED_MINI_APP_CSP =
	"default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* http://localhost:* ws://localhost:* https: wss:; object-src 'none'; frame-ancestors 'self'; base-uri 'self'";

const MIME_BY_EXT: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".wasm": "application/wasm",
	".txt": "text/plain; charset=utf-8",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".ogg": "audio/ogg",
	".mp4": "video/mp4",
	".webm": "video/webm",
};

const NO_CACHE_BASENAMES = new Set<string>([
	"index.html",
	"bundle-manifest.json",
	"manifest.webmanifest",
	"sw.js",
]);

const RESERVED_BRIDGE_PATH_RE =
	/^\/(?:$|health$|favicon\.ico$|ui(?:\/|$)|v1(?:\/|$)|relay(?:\/|$))/i;

/**
 * Returns true when an incoming HTTP request should be routed to the local
 * `dist-web` asset handler:
 * - Always true for `/app` and `/app/*` (so method/security guards apply).
 * - True for `GET`/`HEAD` requests to root-relative `dist-web` asset paths
 *   (`/assets/*`, `/brand/*`, `/manifest.webmanifest`, etc.) that do NOT match
 *   reserved bridge routes (`/`, `/ui`, `/ui/*`, `/v1`, `/v1/*`, `/health`,
 *   `/relay`, `/relay/*`, `/favicon.ico`).
 */
export function shouldHandleWebAppAssetRequest(
	method: string | undefined,
	rawUrl: string | undefined,
): boolean {
	const url = rawUrl ?? "";
	if (/^\/app(?:\/|\?|$)/.test(url)) {
		return true;
	}
	const upperMethod = (method ?? "GET").toUpperCase();
	if (upperMethod !== "GET" && upperMethod !== "HEAD") {
		return false;
	}
	const queryIndex = url.indexOf("?");
	const rawPathname = queryIndex < 0 ? url : url.slice(0, queryIndex);
	if (!rawPathname.startsWith("/")) {
		return false;
	}
	return !RESERVED_BRIDGE_PATH_RE.test(rawPathname);
}

function isStrictlyInsideRoot(candidate: string, root: string): boolean {
	return candidate.startsWith(`${root}${path.sep}`);
}

function getMimeType(filePath: string): string {
	const ext = path.extname(filePath).toLowerCase();
	return Object.hasOwn(MIME_BY_EXT, ext)
		? MIME_BY_EXT[ext]
		: "application/octet-stream";
}

function getCacheControl(relPath: string): string {
	const lowerRel = relPath.toLowerCase();
	const basename = path.posix.basename(lowerRel);
	if (lowerRel.endsWith(".html") || NO_CACHE_BASENAMES.has(basename)) {
		return "no-cache";
	}
	if (lowerRel.startsWith("assets/")) {
		return "public, max-age=31536000, immutable";
	}
	if (lowerRel.startsWith("brand/") || lowerRel.startsWith("backgrounds/")) {
		return "public, max-age=86400";
	}
	return "no-cache";
}

function applyWebAppSecurityHeaders(res: ServerResponse): void {
	res.setHeader("X-Content-Type-Options", "nosniff");
	res.setHeader("X-Frame-Options", "DENY");
	res.setHeader("Referrer-Policy", "no-referrer");
	res.setHeader("Content-Security-Policy", WEB_APP_CSP);
}

function isSameOriginFramableAsset(
	targetRealPath: string,
	webDistRoot: string,
): boolean {
	const relPosixPath = path
		.relative(webDistRoot, targetRealPath)
		.split(path.sep)
		.join("/");
	return (
		relPosixPath.startsWith("hosted-apps/") ||
		relPosixPath === "paid-app-frame.html"
	);
}

/**
 * Creates a loopback-only static asset handler for serving a local `dist-web`
 * bundle under `/app` with strict Host/auth-plane/path/symlink/CSP guards.
 */
export function createWebAppAssetsHandler(opts: WebAppAssetsHandlerOptions) {
	if (typeof opts?.webDistDir !== "string" || opts.webDistDir.trim().length === 0) {
		throw new Error("Invalid webDistDir: non-empty directory path is required");
	}
	let webDistRoot: string;
	try {
		webDistRoot = fs.realpathSync(opts.webDistDir);
	} catch (err: unknown) {
		throw new Error(
			`Invalid webDistDir "${opts.webDistDir}": ${err instanceof Error ? err.message : String(err)}`,
		);
	}
	const rootStat = fs.statSync(webDistRoot);
	if (!rootStat.isDirectory()) {
		throw new Error(`Invalid webDistDir "${opts.webDistDir}": not a directory`);
	}
	const indexCandidate = path.join(webDistRoot, "index.html");
	let indexRealPath: string;
	try {
		indexRealPath = fs.realpathSync(indexCandidate);
	} catch {
		throw new Error(
			`Invalid webDistDir "${opts.webDistDir}": missing index.html`,
		);
	}
	if (!isStrictlyInsideRoot(indexRealPath, webDistRoot)) {
		throw new Error(
			`Invalid webDistDir "${opts.webDistDir}": index.html escapes webDistDir`,
		);
	}
	const indexStat = fs.statSync(indexRealPath);
	if (!indexStat.isFile()) {
		throw new Error(
			`Invalid webDistDir "${opts.webDistDir}": index.html is not a regular file`,
		);
	}

	return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		applyWebAppSecurityHeaders(res);

		const fail = (status: number, error: string): void => {
			if (res.headersSent) return;
			res.setHeader("Cache-Control", "no-store");
			const body = JSON.stringify({ error });
			res.writeHead(status, {
				"Content-Type": "application/json; charset=utf-8",
				"Content-Length": Buffer.byteLength(body, "utf8"),
			});
			res.end(req.method === "HEAD" ? undefined : body);
		};

		// 1. Loopback remote address only
		if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
			fail(403, "loopback_only");
			return;
		}

		// 2. Strict loopback Host header validation
		if (!validateHostHeader(req.headers.host, "127.0.0.1", opts.getBoundPort())) {
			fail(403, "invalid_host");
			return;
		}

		const rawUrl = req.url ?? "";
		const queryIndex = rawUrl.indexOf("?");
		const rawPathname = queryIndex < 0 ? rawUrl : rawUrl.slice(0, queryIndex);
		const rawQuery = queryIndex < 0 ? "" : rawUrl.slice(queryIndex + 1);

		// 3. Reject token/code query parameters
		const searchParams = new URLSearchParams(rawQuery);
		for (const key of searchParams.keys()) {
			if (/^(token|code)$/i.test(key)) {
				fail(401, "query_token_forbidden");
				return;
			}
		}

		// 4. Reject Authorization header (wrong auth plane)
		if (req.headers.authorization !== undefined) {
			fail(403, "wrong_auth_plane");
			return;
		}

		// 5. Allow GET and HEAD only
		const method = (req.method ?? "GET").toUpperCase();
		if (method !== "GET" && method !== "HEAD") {
			fail(405, "method_not_allowed");
			return;
		}

		// 6. Strict raw path hygiene before decoding
		if (
			rawPathname.includes("\0") ||
			rawPathname.includes("\\") ||
			/%2e|%2f|%5c/i.test(rawPathname)
		) {
			fail(403, "invalid_path");
			return;
		}

		let decodedPathname: string;
		try {
			decodedPathname = decodeURIComponent(rawPathname);
		} catch {
			fail(400, "invalid_path");
			return;
		}

		if (decodedPathname.includes("\0") || decodedPathname.includes("\\")) {
			fail(403, "invalid_path");
			return;
		}

		const isAppPrefix =
			decodedPathname === "/app" || decodedPathname.startsWith("/app/");

		if (!isAppPrefix) {
			if (
				!decodedPathname.startsWith("/") ||
				RESERVED_BRIDGE_PATH_RE.test(decodedPathname)
			) {
				fail(404, "not_found");
				return;
			}
		}

		const rel = isAppPrefix
			? decodedPathname.slice("/app".length)
			: decodedPathname;
		const serveFile = async (
			targetRealPath: string,
			relForHeaders: string,
		): Promise<void> => {
			let content: Buffer;
			try {
				content = await fs.promises.readFile(targetRealPath);
			} catch {
				fail(404, "not_found");
				return;
			}
			if (isSameOriginFramableAsset(targetRealPath, webDistRoot)) {
				res.setHeader("X-Frame-Options", "SAMEORIGIN");
				res.setHeader("Content-Security-Policy", EMBEDDED_MINI_APP_CSP);
			}
			res.setHeader("Cache-Control", getCacheControl(relForHeaders));
			res.writeHead(200, {
				"Content-Type": getMimeType(targetRealPath),
				"Content-Length": content.length,
			});
			res.end(method === "HEAD" ? undefined : content);
		};

		const serveIndexHtml = async (): Promise<void> => {
			let realIndex: string;
			try {
				realIndex = await fs.promises.realpath(indexCandidate);
			} catch {
				fail(404, "not_found");
				return;
			}
			if (!isStrictlyInsideRoot(realIndex, webDistRoot)) {
				fail(403, "invalid_path");
				return;
			}
			await serveFile(realIndex, "index.html");
		};

		if (isAppPrefix && (rel === "" || rel === "/")) {
			await serveIndexHtml();
			return;
		}

		const cleanRel = rel.replace(/^\/+/, "");
		if (!cleanRel) {
			fail(404, "not_found");
			return;
		}
		const segments = cleanRel.split("/");
		for (const seg of segments) {
			if (seg === ".." || seg === "." || seg.startsWith(".")) {
				fail(403, "invalid_path");
				return;
			}
		}

		const candidate = path.resolve(webDistRoot, cleanRel);
		if (!isStrictlyInsideRoot(candidate, webDistRoot)) {
			fail(403, "invalid_path");
			return;
		}

		let realCandidate: string;
		try {
			realCandidate = await fs.promises.realpath(candidate);
		} catch (err: unknown) {
			const code = (err as NodeJS.ErrnoException)?.code;
			if (code === "ENOENT" || code === "ENOTDIR") {
				// SPA fallback ONLY for extensionless paths under /app/*
				if (isAppPrefix && !/\.[^/]+$/.test(cleanRel)) {
					await serveIndexHtml();
					return;
				}
				fail(404, "not_found");
				return;
			}
			fail(404, "not_found");
			return;
		}

		if (!isStrictlyInsideRoot(realCandidate, webDistRoot)) {
			fail(403, "invalid_path");
			return;
		}

		let stat: fs.Stats;
		try {
			stat = await fs.promises.stat(realCandidate);
		} catch {
			fail(404, "not_found");
			return;
		}

		if (!stat.isFile()) {
			if (isAppPrefix && !/\.[^/]+$/.test(cleanRel)) {
				await serveIndexHtml();
				return;
			}
			fail(404, "not_found");
			return;
		}

		await serveFile(realCandidate, cleanRel);
	};
}

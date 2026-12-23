import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { validateHostHeader } from "./security.js";

const secret = () => randomBytes(32).toString("hex");
function equal(a: string, b: string): boolean {
	return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}
export interface ControlSession { sessionId: string; csrfToken: string; expiresAt: number }
export class ControlSessionManager {
	private codes = new Map<string, number>();
	private sessions = new Map<string, ControlSession>();
	constructor(private readonly now: () => number = Date.now, private readonly sessionTtlMs = 12 * 60 * 60 * 1000) {}
	mintBootstrapCode(ttlMs = 30_000): string {
		for (const [code, expiry] of this.codes) if (expiry <= this.now()) this.codes.delete(code);
		if (this.codes.size >= 16) throw Object.assign(new Error("bootstrap_limit"), { status: 429 });
		const code = secret(); this.codes.set(code, this.now() + ttlMs); return code;
	}
	exchangeBootstrapCode(code: string): ControlSession | null {
		const expiry = this.codes.get(code); this.codes.delete(code);
		if (expiry === undefined || expiry <= this.now()) return null;
		const session = { sessionId: secret(), csrfToken: secret(), expiresAt: this.now() + this.sessionTtlMs };
		this.sessions.set(session.sessionId, session); return { ...session };
	}
	buildSetCookie(session: ControlSession): string { return `naia_ctrl=${session.sessionId}; HttpOnly; SameSite=Strict; Path=/v1/control; Max-Age=${Math.max(1, Math.floor(this.sessionTtlMs / 1000))}`; }
	validateSessionCookie(header: string | undefined): ControlSession | null {
		const id = header?.split(";").map(v => v.trim()).find(v => v.startsWith("naia_ctrl="))?.slice(10);
		if (!id) return null;
		const session = this.sessions.get(id);
		if (!session) return null;
		if (session.expiresAt <= this.now()) { this.sessions.delete(id); return null; }
		return { ...session };
	}
	revokeSession(id: string): void { this.sessions.delete(id); }
}
export function applyControlSecurityHeaders(res: ServerResponse, opts: { isUi?: boolean } = {}): void {
	res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
	res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("X-Frame-Options", "DENY"); res.setHeader("Referrer-Policy", "no-referrer");
	if (!opts.isUi) res.setHeader("Cache-Control", "no-store");
}
export type ControlAuthorization = { ok: true; authMode: "control_token" | "cookie" | "bootstrap"; sessionId?: string } | { ok: false; status: number; error: string };
export function authorizeControlRequest(req: IncomingMessage, opts: { port: number; controlToken: string; sessions: ControlSessionManager; allowUnauthenticatedBootstrapExchange?: boolean }): ControlAuthorization {
	const fail = (status: number, error: string): ControlAuthorization => ({ ok: false, status, error });
	if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return fail(403, "loopback_only");
	const host = req.headers.host;
	if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535 || !validateHostHeader(host, "127.0.0.1", opts.port)) return fail(403, "invalid_host");
	let url: URL; try { url = new URL(req.url ?? "/", `http://${host}`); } catch { return fail(401, "query_token_forbidden"); }
	if ([...url.searchParams.keys()].some(k => /^(token|code)$/i.test(k))) return fail(401, "query_token_forbidden");
	if (req.headers.authorization !== undefined) return fail(403, "wrong_auth_plane");
	const method = (req.method ?? "GET").toUpperCase();
	const mutating = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
	const origin = req.headers.origin;
	const allowedOrigins = [`http://127.0.0.1:${opts.port}`, `http://localhost:${opts.port}`, `http://[::1]:${opts.port}`];
	if ((origin !== undefined && !allowedOrigins.includes(origin.toLowerCase())) || (mutating && req.headers["sec-fetch-site"] !== undefined && req.headers["sec-fetch-site"] !== "same-origin")) return fail(403, "csrf_blocked");
	if (opts.allowUnauthenticatedBootstrapExchange && method === "POST" && url.pathname === "/v1/control/session") return { ok: true, authMode: "bootstrap" };
	const token = req.headers["x-naia-control-token"];
	if (typeof token === "string" && opts.controlToken && equal(token, opts.controlToken)) return { ok: true, authMode: "control_token" };
	const session = opts.sessions.validateSessionCookie(req.headers.cookie);
	if (session) {
		const csrf = req.headers["x-naia-csrf-token"];
		if (mutating && (typeof csrf !== "string" || !equal(csrf, session.csrfToken))) return fail(403, "csrf_blocked");
		return { ok: true, authMode: "cookie", sessionId: session.sessionId };
	}
	return fail(401, "unauthorized");
}
export function computeConfigEtag(serializedJson: string): string { return `"cfg-${createHash("sha256").update(serializedJson).digest("hex").slice(0, 16)}"`; }
export function matchesIfMatch(header: string | undefined, currentEtag: string): boolean { return !!header && header.split(",").some(value => value.trim() === currentEtag || value.trim() === "*"); }

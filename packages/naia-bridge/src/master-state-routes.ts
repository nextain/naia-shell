import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuditLogger } from "./audit-log.js";
import {
	isMasterStateDomain,
	MASTER_STATE_DOMAINS,
	type MasterStateDomain,
	MasterStateError,
	MAX_MASTER_STATE_PATCH_BYTES,
} from "./master-state-contract.js";
import type { MasterStateStore } from "./master-state-store.js";
import { hasPairingScope, type PairingStore } from "./pairing.js";
import type { PairingTokenScope } from "./shell-tools-contract.js";

const sendJson = (res: ServerResponse, status: number, data: unknown): void => {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(data));
};

function parseNonNegativeInt(value: string | null): number | undefined {
	if (value === null) return undefined;
	if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
		throw new MasterStateError(400, "invalid_query");
	}
	return Number(value);
}

async function readBoundedBody(
	req: IncomingMessage,
	limit: number,
): Promise<Buffer> {
	const contentLength = req.headers["content-length"];
	if (contentLength !== undefined && Number(contentLength) > limit) {
		req.pause();
		throw new MasterStateError(413, "payload_too_large");
	}
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let done = false;
		req.on("data", (part: Buffer) => {
			if (done) return;
			size += part.length;
			if (size > limit) {
				done = true;
				chunks.length = 0;
				req.pause();
				reject(new MasterStateError(413, "payload_too_large"));
				return;
			}
			chunks.push(part);
		});
		req.once("end", () => {
			if (!done) {
				done = true;
				resolve(Buffer.concat(chunks, size));
			}
		});
		req.once("error", (error) => {
			if (!done) {
				done = true;
				reject(error);
			}
		});
		req.once("aborted", () => {
			if (!done) {
				done = true;
				reject(new Error("request_aborted"));
			}
		});
	});
}

function hasMasterStateAccess(scopes: readonly PairingTokenScope[] | undefined): boolean {
	return (
		hasPairingScope(scopes, "workspace:sync") ||
		hasPairingScope(scopes, "chat:stream")
	);
}

export interface MasterStateLeaseProvider {
	masterEpoch: number;
	role?: string;
	assertActiveMasterLease(): void;
}

export interface CreateMasterStateRoutesDeps {
	store: MasterStateStore;
	pairingStore: PairingStore;
	audit: AuditLogger;
	getBridgeId: () => string;
	master?: () => MasterStateLeaseProvider | null;
	accountScoped?: boolean;
}

export function createMasterStateRoutes(deps: CreateMasterStateRoutesDeps) {
	return async (
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
		auth: { tokenId: string; scopes?: PairingTokenScope[]; bearer: string },
	): Promise<void> => {
		const method = req.method ?? "GET";
		const parts = url.pathname.split("/").slice(3); // after /v1/master-state/
		const action = parts[0] ?? "unknown";
		let status = 200;
		let auditDomain: string | undefined;

		try {
			if (!hasMasterStateAccess(auth.scopes)) {
				throw new MasterStateError(403, "forbidden_scope");
			}

			const lease = deps.master?.() ?? null;
			const masterEpoch = lease?.masterEpoch ?? 0;
			const role = lease?.role ?? "master";
			const bridgeId = deps.getBridgeId();

			// GET /v1/master-state/meta
			if (method === "GET" && action === "meta" && parts.length === 1) {
				const meta = await deps.store.getMeta({
					bridgeId,
					role,
					masterEpoch,
				});
				sendJson(res, 200, meta);
				return;
			}

			// GET /v1/master-state/snapshot
			if (method === "GET" && action === "snapshot" && parts.length === 1) {
				const domainsParam = url.searchParams.get("domains");
				let domains: MasterStateDomain[] | undefined;
				if (domainsParam !== null) {
					const rawList = domainsParam
						.split(",")
						.map((item) => item.trim())
						.filter((item) => item.length > 0);
					if (rawList.length === 0) {
						throw new MasterStateError(400, "invalid_domain");
					}
					const deduped: MasterStateDomain[] = [];
					for (const item of rawList) {
						if (!isMasterStateDomain(item)) {
							throw new MasterStateError(400, "invalid_domain");
						}
						if (!deduped.includes(item)) deduped.push(item);
					}
					domains = deduped;
				}
				const sinceRev = parseNonNegativeInt(url.searchParams.get("sinceRev"));
				const snapshot = await deps.store.getSnapshot({
					bridgeId,
					masterEpoch,
					domains: domains ?? [...MASTER_STATE_DOMAINS],
					sinceRev,
				});
				sendJson(res, 200, snapshot);
				return;
			}

			// POST /v1/master-state/patch
			if (method === "POST" && action === "patch" && parts.length === 1) {
				const raw = await readBoundedBody(req, MAX_MASTER_STATE_PATCH_BYTES);
				let parsed: unknown;
				try {
					parsed = JSON.parse(raw.toString("utf8"));
				} catch {
					throw new MasterStateError(400, "invalid_json");
				}
				if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
					throw new MasterStateError(400, "invalid_payload");
				}
				const body = parsed as Record<string, unknown>;
				if (typeof body.domain === "string") {
					auditDomain = body.domain;
				}

				const deviceId =
					body.deviceId === undefined ? auth.tokenId : body.deviceId;
				const patchMasterEpoch = body.masterEpoch;

				const assertCommitAllowed = (): void => {
					if (!deps.pairingStore.verifyToken(auth.bearer).valid) {
						throw new MasterStateError(403, "device_revoked");
					}
					const currentLease = deps.master?.() ?? null;
					if (deps.accountScoped || currentLease) {
						if (!currentLease) {
							throw new MasterStateError(503, "master_lease_expired", true);
						}
						try {
							currentLease.assertActiveMasterLease();
						} catch {
							throw new MasterStateError(503, "master_lease_expired", true);
						}
						if (currentLease.masterEpoch !== patchMasterEpoch) {
							throw new MasterStateError(409, "stale_master_epoch", false, {
								currentMasterEpoch: currentLease.masterEpoch,
							});
						}
					}
				};

				const result = await deps.store.applyPatch({
					baseRev: body.baseRev as number,
					masterEpoch: patchMasterEpoch as number,
					deviceId: deviceId as string,
					domain: body.domain as MasterStateDomain,
					payload: body.payload,
					conflictPolicy: body.conflictPolicy as
						| "reject"
						| "conflict_copy"
						| undefined,
					assertCommitAllowed,
				});
				sendJson(res, 200, result);
				return;
			}

			// GET /v1/master-state/devices
			if (method === "GET" && action === "devices" && parts.length === 1) {
				sendJson(res, 200, {
					devices: deps.pairingStore.listDevices(),
				});
				return;
			}

			// POST /v1/master-state/devices/:tokenId/revoke
			if (
				method === "POST" &&
				action === "devices" &&
				parts.length === 3 &&
				parts[2] === "revoke"
			) {
				let targetTokenId: string;
				try {
					targetTokenId = decodeURIComponent(parts[1] ?? "").trim();
				} catch {
					throw new MasterStateError(400, "invalid_token_id");
				}
				if (!targetTokenId) {
					throw new MasterStateError(400, "invalid_token_id");
				}
				const revoked = await deps.pairingStore.revokeDevice(targetTokenId);
				if (!revoked) {
					throw new MasterStateError(404, "device_not_found");
				}
				sendJson(res, 200, {
					ok: true,
					tokenId: targetTokenId,
					revoked: true,
				});
				return;
			}

			throw new MasterStateError(404, "not_found");
		} catch (error) {
			const err =
				error instanceof MasterStateError
					? error
					: new MasterStateError(500, "internal_error");
			status = err.status;
			if (!res.headersSent) {
				if (err.status === 413) {
					res.setHeader("connection", "close");
				}
				sendJson(res, err.status, {
					error: err.error,
					...(err.retryable ? { retryable: true } : {}),
					...(err.details ?? {}),
					...(err.message && err.message !== err.error
						? { message: err.message }
						: {}),
				});
			}
		} finally {
			void deps.audit
				.record({
					event: "master_state",
					method,
					path: `/v1/master-state/${action}`,
					status,
					detail: {
						tokenId: auth.tokenId,
						action,
						...(auditDomain ? { domain: auditDomain } : {}),
					},
				})
				.catch(() => {});
		}
	};
}

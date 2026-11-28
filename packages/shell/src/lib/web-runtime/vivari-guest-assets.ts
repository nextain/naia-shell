import { getWebBasePath } from "./web-assets";

export type GuestAssetFetch = (url: string) => Promise<Response>;

export interface GuestAssetRecord {
	role: string;
	path: string;
	url: string;
	bytes: number;
	sha256: string;
	sourceSha256?: string;
}

export interface GuestAssetManifest {
	version: 1;
	base: string;
	files: GuestAssetRecord[];
}

export interface VerifiedGuestAssets {
	manifest: GuestAssetManifest;
	guest: Uint8Array;
	harnessJs: Uint8Array;
	harnessWasm: Uint8Array;
	vivariIndexUrl: string;
}

const MISSING = "vivari_codex_assets_missing";
const REQUIRED_ROLES = [
	"guest",
	"harness-js",
	"harness-wasm",
	"vivari-index",
] as const;

interface LoaderDeps {
	fetchAsset: GuestAssetFetch;
	base?: string;
}

function missing(detail: string): Error {
	return new Error(`${MISSING}: ${detail}`);
}

function normalizeBase(base?: string): string {
	return getWebBasePath(base);
}

function isRecord(value: unknown): value is GuestAssetRecord {
	if (!value || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return (
		typeof record.role === "string" &&
		typeof record.path === "string" &&
		typeof record.url === "string" &&
		typeof record.sha256 === "string" &&
		typeof record.bytes === "number" &&
		Number.isInteger(record.bytes)
	);
}

export async function loadGuestAssetManifest(
	deps: LoaderDeps,
): Promise<GuestAssetManifest> {
	const url = `${normalizeBase(deps.base)}codex-guest/manifest.json`;
	let response: Response;
	try {
		response = await deps.fetchAsset(url);
	} catch {
		throw missing("manifest");
	}
	if (!response.ok) throw missing("manifest");
	let parsed: unknown;
	try {
		parsed = await response.json();
	} catch {
		throw missing("manifest");
	}
	const manifest = parsed as Partial<GuestAssetManifest> | null;
	if (
		!manifest ||
		manifest.version !== 1 ||
		!Array.isArray(manifest.files) ||
		!manifest.files.every(isRecord)
	) {
		throw missing("manifest");
	}
	return manifest as GuestAssetManifest;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

async function fetchVerified(
	fetchAsset: GuestAssetFetch,
	record: GuestAssetRecord,
): Promise<Uint8Array> {
	let response: Response;
	try {
		response = await fetchAsset(record.url);
	} catch {
		throw missing(record.path);
	}
	if (!response.ok) throw missing(record.path);
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.length !== record.bytes) throw missing(`${record.path} size`);
	if ((await sha256Hex(bytes)) !== record.sha256) {
		throw missing(`${record.path} sha256`);
	}
	return bytes;
}

export async function loadVerifiedGuestAssets(
	deps: LoaderDeps,
): Promise<VerifiedGuestAssets> {
	const manifest = await loadGuestAssetManifest(deps);
	const byRole = new Map(manifest.files.map((file) => [file.role, file]));
	for (const role of REQUIRED_ROLES) {
		if (!byRole.has(role)) throw missing(role);
	}
	const guestRecord = byRole.get("guest") as GuestAssetRecord;
	const harnessJsRecord = byRole.get("harness-js") as GuestAssetRecord;
	const harnessWasmRecord = byRole.get("harness-wasm") as GuestAssetRecord;
	const indexRecord = byRole.get("vivari-index") as GuestAssetRecord;
	const [guest, harnessJs, harnessWasm] = await Promise.all([
		fetchVerified(deps.fetchAsset, guestRecord),
		fetchVerified(deps.fetchAsset, harnessJsRecord),
		fetchVerified(deps.fetchAsset, harnessWasmRecord),
	]);
	await fetchVerified(deps.fetchAsset, indexRecord);
	return {
		manifest,
		guest,
		harnessJs,
		harnessWasm,
		vivariIndexUrl: indexRecord.url,
	};
}

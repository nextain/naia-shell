import { webAdkOpfsPath } from "./web-adk-path";
import type { WebFs } from "./web-fs";

export interface VivariMount {
	guest: string;
	hostRelative: string;
}

export const VIVARI_MOUNTS: readonly VivariMount[] = [
	{ guest: "/workspace/docs", hostRelative: "work/docs" },
	{ guest: "/workspace/vibe", hostRelative: "work/vibe" },
];

export const VIVARI_WRITABLE_EXTRA_MOUNTS: readonly VivariMount[] = [
	{ guest: "/workspace/work", hostRelative: "work" },
	{ guest: "/workspace/ax", hostRelative: "ax" },
	{ guest: "/workspace/projects", hostRelative: "projects" },
];

export const VIVARI_READONLY_MOUNTS: readonly VivariMount[] = [
	{ guest: "/workspace/conversations", hostRelative: "conversations" },
	{ guest: "/workspace/naia-settings", hostRelative: "naia-settings" },
];

const VIVARI_SINGLE_FILE_MOUNTS: readonly VivariMount[] = [
	{ guest: "/workspace/AGENTS.md", hostRelative: "AGENTS.md" },
];

const ALL_WRITABLE_MOUNTS: readonly VivariMount[] = [
	...VIVARI_MOUNTS,
	...VIVARI_WRITABLE_EXTRA_MOUNTS,
];

const ALL_READABLE_MOUNTS: readonly VivariMount[] = [
	...ALL_WRITABLE_MOUNTS,
	...VIVARI_READONLY_MOUNTS,
];

export interface VivariMountHost {
	read(guestPath: string): Promise<string | null>;
	readBytes(guestPath: string): Promise<Uint8Array | null>;
	write(guestPath: string, data: string | Uint8Array): Promise<void>;
	list(guestPath: string): Promise<string[]>;
}

function denied(path: unknown): Error {
	return new Error(`vivari_mount_denied:${String(path)}`);
}

function resolve(
	path: string,
	allowMountRoot: boolean,
	mode: "read" | "write" = "write",
): string {
	if (typeof path !== "string" || !path.startsWith("/")) throw denied(path);
	if (path.includes("\\") || path.includes("\0")) throw denied(path);
	if (allowMountRoot && (path === "/workspace" || path === "/workspace/")) {
		return webAdkOpfsPath("");
	}
	if (mode === "read" && !allowMountRoot) {
		for (const fileMount of VIVARI_SINGLE_FILE_MOUNTS) {
			if (path === fileMount.guest) {
				return webAdkOpfsPath(fileMount.hostRelative);
			}
		}
	}
	const mounts = mode === "read" ? ALL_READABLE_MOUNTS : ALL_WRITABLE_MOUNTS;
	for (const mount of mounts) {
		const isRoot =
			path === mount.guest || (allowMountRoot && path === `${mount.guest}/`);
		if (isRoot) {
			if (!allowMountRoot) throw denied(path);
			return webAdkOpfsPath(mount.hostRelative);
		}
		if (!path.startsWith(`${mount.guest}/`)) continue;
		const rest = path.slice(mount.guest.length + 1);
		const segments = rest.split("/");
		for (const segment of segments) {
			if (
				segment === "" ||
				segment === "." ||
				segment === ".." ||
				segment.startsWith(".")
			) {
				throw denied(path);
			}
		}
		return webAdkOpfsPath(`${mount.hostRelative}/${rest}`);
	}
	throw denied(path);
}

export function resolveVivariMountPath(guestPath: string): string {
	return resolve(guestPath, false, "write");
}

/**
 * B단계/SC1 증거 절차용: 셸이 쓴 파일을 새 마운트 호스트(브라우저 재시작
 * 흉내)로 다시 읽어 같은 바이트가 돌아오는지 확인한다.
 * 마운트 밖 경로는 쓰기 전에 `vivari_mount_denied` 로 거절한다.
 */
export async function verifyVivariMountRoundTrip(deps: {
	fs: WebFs;
	guestPath: string;
	data: string | Uint8Array;
}): Promise<{ hostPath: string; readBack: string | null }> {
	await createVivariMountHost({ fs: deps.fs }).write(deps.guestPath, deps.data);
	const hostPath = resolveVivariMountPath(deps.guestPath);
	const readBack = await createVivariMountHost({ fs: deps.fs }).read(
		deps.guestPath,
	);
	return { hostPath, readBack };
}

export function createVivariMountHost(deps: { fs: WebFs }): VivariMountHost {
	const { fs } = deps;
	return {
		async read(guestPath) {
			return fs.readText(resolve(guestPath, false, "read"));
		},
		async readBytes(guestPath) {
			const hostPath = resolve(guestPath, false, "read");
			if (fs.readBytes) return fs.readBytes(hostPath);
			const text = await fs.readText(hostPath);
			return text === null ? null : new TextEncoder().encode(text);
		},
		async write(guestPath, data) {
			await fs.writeBytes(resolve(guestPath, false, "write"), data);
		},
		async list(guestPath) {
			const hostPath = resolve(guestPath, true, "read");
			const entries = (await fs.listEntries?.(hostPath)) ?? [];
			return entries.filter((name) => !name.startsWith(".")).sort();
		},
	};
}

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

export interface VivariMountHost {
	read(guestPath: string): Promise<string | null>;
	write(guestPath: string, data: string | Uint8Array): Promise<void>;
	list(guestPath: string): Promise<string[]>;
}

function denied(path: unknown): Error {
	return new Error(`vivari_mount_denied:${String(path)}`);
}

function resolve(path: string, allowMountRoot: boolean): string {
	if (typeof path !== "string" || !path.startsWith("/")) throw denied(path);
	if (path.includes("\\") || path.includes("\0")) throw denied(path);
	for (const mount of VIVARI_MOUNTS) {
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
			if (segment === "" || segment === "." || segment === "..") {
				throw denied(path);
			}
		}
		return webAdkOpfsPath(`${mount.hostRelative}/${rest}`);
	}
	throw denied(path);
}

export function resolveVivariMountPath(guestPath: string): string {
	return resolve(guestPath, false);
}

export function createVivariMountHost(deps: { fs: WebFs }): VivariMountHost {
	const { fs } = deps;
	return {
		async read(guestPath) {
			return fs.readText(resolve(guestPath, false));
		},
		async write(guestPath, data) {
			await fs.writeBytes(resolve(guestPath, false), data);
		},
		async list(guestPath) {
			const hostPath = resolve(guestPath, true);
			const entries = (await fs.listEntries?.(hostPath)) ?? [];
			return [...entries].sort();
		},
	};
}

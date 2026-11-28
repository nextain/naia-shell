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
	readBytes(guestPath: string): Promise<Uint8Array | null>;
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
	await createVivariMountHost({ fs: deps.fs }).write(
		deps.guestPath,
		deps.data,
	);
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
			return fs.readText(resolve(guestPath, false));
		},
		async readBytes(guestPath) {
			const hostPath = resolve(guestPath, false);
			if (fs.readBytes) return fs.readBytes(hostPath);
			const text = await fs.readText(hostPath);
			return text === null ? null : new TextEncoder().encode(text);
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

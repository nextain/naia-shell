import { useSyncExternalStore } from "react";

let host: HTMLElement | null = null;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
export function setMusicHost(node: HTMLElement | null) {
	if (host === node) return;
	host = node;
	for (const listener of listeners) listener();
}
export function useMusicHost() {
	return useSyncExternalStore(
		subscribe,
		() => host,
		() => null,
	);
}

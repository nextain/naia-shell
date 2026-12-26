import { useAppStore } from "../../stores/app";

// Only a navigation intent. Never carry persona or card text in a URL.
const listeners = new Set<() => void>();
let requested = false;
export const creationRequested = () => requested;
export function onCreationRequest(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
export function setCreationRequested(next: boolean) {
	requested = next;
	for (const notify of listeners) notify();
}
export function openShellStudioCreator() {
	setCreationRequested(true);
	useAppStore.getState().setActiveApp("land.naia.studio");
}

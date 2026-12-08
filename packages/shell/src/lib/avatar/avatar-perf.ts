export const MOBILE_MIN_FRAME_INTERVAL_MS = 30;

export function isMobileAvatarMode(): boolean {
	return (
		typeof document !== "undefined" &&
		document.documentElement?.dataset?.naiaMobile === "true"
	);
}

export function avatarSmoothingQuality(): ImageSmoothingQuality {
	return isMobileAvatarMode() ? "medium" : "high";
}

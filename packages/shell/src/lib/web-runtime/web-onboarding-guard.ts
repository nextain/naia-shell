export interface OnboardingConfigLike {
	onboardingComplete?: boolean;
}

/**
 * Determine whether the onboarding overlay should be shown after login/sync or
 * workspace config hydration.
 *
 * - Desktop mode (`!isWeb`): preserves the exact existing behavior
 *   (`cfg?.onboardingComplete !== true`).
 * - Web mode (`isWeb`):
 *   - If `resetPending === true` (explicit user-triggered Reset), always
 *     returns `true` even when `webAuthenticated === true` so OnboardingWizard
 *     stays open until the user completes onboarding.
 *   - Otherwise (`!resetPending`), prevents `web-adk` template hydration
 *     (where `onboardingComplete` is omitted/undefined) or portal login/sync
 *     from trapping web/mobile users in an unintended onboarding overlay. Only
 *     an explicit `onboardingComplete === false` when not yet authenticated
 *     opens onboarding.
 */
export function shouldShowOnboardingInWebMode(
	cfg: OnboardingConfigLike | null | undefined,
	isWeb: boolean,
	webAuthenticated = false,
	resetPending = false,
): boolean {
	if (!isWeb) {
		return cfg?.onboardingComplete !== true;
	}
	if (resetPending) {
		return true;
	}
	if (webAuthenticated) {
		return false;
	}
	return cfg?.onboardingComplete === false;
}

interface BootstrapShellDependencies {
	initializeI18n: () => Promise<void>;
	renderApp: () => void;
	afterRender?: () => void;
	registerProjectApp: () => Promise<unknown>;
	onProjectRegistrationFailure: (error: unknown) => void;
}

export interface PhasedBootstrapDependencies<TApp> {
	/** Phase A: synchronous/localStorage prep that must complete before App or i18n reads config. */
	prepareRuntime: () => Promise<void> | void;
	/** Phase B1: async network/worker boot (auth session sync, ADK check, MAS worker). */
	bootRuntimeAsync: () => Promise<unknown>;
	/** Phase B2: dynamic import("./App"). */
	loadApp: () => Promise<TApp>;
	/** Phase B3: i18n initialization. */
	initializeI18n: () => Promise<void>;
	/** Phase C: render strictly after Phase B1+B2+B3 all settle. */
	renderApp: (app: TApp) => void;
	afterRender?: () => void;
	registerProjectApp: () => Promise<unknown>;
	onProjectRegistrationFailure: (error: unknown) => void;
}

export async function bootstrapShell({
	initializeI18n,
	renderApp,
	afterRender,
	registerProjectApp,
	onProjectRegistrationFailure,
}: BootstrapShellDependencies): Promise<void> {
	await initializeI18n();
	renderApp();
	afterRender?.();
	try {
		await registerProjectApp();
	} catch (error) {
		onProjectRegistrationFailure(error);
	}
}

export async function runPhasedBootstrap<TApp>({
	prepareRuntime,
	bootRuntimeAsync,
	loadApp,
	initializeI18n,
	renderApp,
	afterRender,
	registerProjectApp,
	onProjectRegistrationFailure,
}: PhasedBootstrapDependencies<TApp>): Promise<void> {
	await prepareRuntime();
	const i18nPromise = initializeI18n();
	const appPromise = loadApp();
	const runtimeBootPromise = bootRuntimeAsync();
	const [app] = await Promise.all([appPromise, i18nPromise, runtimeBootPromise]);
	await bootstrapShell({
		initializeI18n: () => i18nPromise,
		renderApp: () => renderApp(app),
		afterRender,
		registerProjectApp,
		onProjectRegistrationFailure,
	});
}

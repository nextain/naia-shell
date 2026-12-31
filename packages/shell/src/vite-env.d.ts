/// <reference types="vite/client" />

interface ImportMetaEnv {
	readonly VITE_ENABLE_DEV_BREAKWATER?: string;
	readonly VITE_DEV_BREAKWATER_VERSION?: string;
	readonly VITE_DEV_BREAKWATER_NAME?: string;
	readonly VITE_DEV_BREAKWATER_NAMES?: string;
	readonly VITE_DEV_BREAKWATER_DESCRIPTION?: string;
}

declare const __USAGE_VERSION__: string;

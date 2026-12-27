import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { localizeStoreProduct } from "../lib/app-catalog";
import { loadInstalledApps } from "../lib/app-loader";
import { appRegistry } from "../lib/app-registry";
import {
	AppStoreHttpError,
	type StoreProductSummary,
	buildWebStoreUrl,
	getPlatformAppStoreAdapter,
} from "../lib/app-store-adapter";
import { isPaidStoreOnlyApp } from "../lib/app-catalog-ids";
import { NAIA_WEB_BASE_URL } from "../lib/config";
import { getLocale, t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { getWebAdkStatus, subscribeWebAdkStatus } from "../lib/web-runtime/web-adk-status";
import { isWebMode } from "../lib/web-runtime/web-assets";
import {
	readWebAppInstallId,
	WEB_APP_INSTALL_PARAM,
} from "../lib/web-runtime/web-app-install-link";
import { openWebLoginPrompt } from "../lib/web-runtime/web-login-prompt";
import { useAppStore } from "../stores/app";

type CatalogState =
	| { status: "loading" | "unavailable" | "failed" }
	| { status: "ready"; item: StoreProductSummary };

const ISSUE_COPY_KEY = {
	signIn: "webAppInstall.signIn",
	notOwned: "webAppInstall.notOwned",
	failed: "webAppInstall.failed",
} as const;

export function WebAppInstallLink({ ready }: { ready: boolean }) {
	const [dismissedSearch, setDismissedSearch] = useState<string | null>(null);
	const workspace = useSyncExternalStore(subscribeWebAdkStatus, getWebAdkStatus);
	if (
		!ready ||
		!isWebMode() ||
		isKioskDemo() ||
		typeof window === "undefined"
	) return null;

	const search = window.location.search;
	const params = new URLSearchParams(search);
	if (search === dismissedSearch || !params.has(WEB_APP_INSTALL_PARAM)) return null;
	const appId = readWebAppInstallId(params);
	// Paid store-only apps do not require workspace files. Still require
	// authoritative gateway catalog, explicit active entitlement, and never
	// auto-create a workspace or auto-purchase — even while workspace setup runs.
	const standalonePaidApp = appId !== null && isPaidStoreOnlyApp(appId);
	if (workspace.phase !== "ready" && !standalonePaidApp) return null;

	const close = () => {
		const url = new URL(window.location.href);
		url.searchParams.delete(WEB_APP_INSTALL_PARAM);
		window.history.replaceState(window.history.state, "", url);
		setDismissedSearch(search);
	};

	return (
		<InstallConfirmation
			key={search}
			appId={appId}
			onClose={close}
		/>
	);
}

export function InstallConfirmation({
	appId,
	allowFreeClaim = false,
	onClose,
}: {
	appId: string | null;
	allowFreeClaim?: boolean;
	onClose: () => void;
}) {
	const [catalog, setCatalog] = useState<CatalogState>({
		status: appId ? "loading" : "unavailable",
	});
	const [attempt, setAttempt] = useState(0);
	const [busy, setBusy] = useState(false);
	const [issue, setIssue] = useState<"signIn" | "notOwned" | "failed" | null>(null);
	const busyRef = useRef(false);
	const dialogRef = useRef<HTMLElement>(null);
	const setActiveApp = useAppStore((state) => state.setActiveApp);
	useAppStore((state) => state.appListVersion);

	useEffect(() => {
		dialogRef.current?.focus();
	}, []);

	useEffect(() => {
		if (!appId) return;
		let active = true;
		const adapter = getPlatformAppStoreAdapter();
		if (adapter.kind !== "web-http") return;
		void adapter.listCatalog().then(
			(entries) => {
				if (!active) return;
				const item = entries.find((entry) => entry.appId === appId);
				setCatalog(item ? { status: "ready", item } : { status: "unavailable" });
			},
			() => {
				if (active) setCatalog({ status: "failed" });
			},
		);
		return () => { active = false; };
	}, [appId, attempt]);

	const locale = getLocale();
	const product = catalog.status === "ready" ? localizeStoreProduct(catalog.item, locale) : null;
	const installed = appId ? Boolean(appRegistry.get(appId)) : false;
	const shopUrl = buildWebStoreUrl(`${NAIA_WEB_BASE_URL.replace(/\/$/u, "")}/${locale}/apps`);

	const confirm = async () => {
		if (!appId || catalog.status !== "ready" || busyRef.current) return;
		const adapter = getPlatformAppStoreAdapter();
		if (adapter.kind !== "web-http") return;
		busyRef.current = true;
		setBusy(true);
		setIssue(null);
		try {
			const entries = await adapter.listCatalog();
			if (!entries.some((entry) => entry.appId === appId)) {
				setCatalog({ status: "unavailable" });
				return;
			}
			if (appRegistry.get(appId)) {
				if (!(await adapter.checkEntitlement(appId, { requireExplicit: true }))) {
					setIssue("notOwned");
					return;
				}
			} else {
				await adapter.installApp(
					appId,
					allowFreeClaim
						? { purchaseIfNeeded: false, allowFreeClaim: true }
						: { purchaseIfNeeded: false },
				);
				await loadInstalledApps();
				if (!appRegistry.get(appId)) {
					setIssue("failed");
					return;
				}
			}
			setActiveApp(appId);
			onClose();
		} catch (error) {
			if (error instanceof AppStoreHttpError && error.code === "not_entitled") {
				setIssue("notOwned");
			} else if (
				error instanceof AppStoreHttpError &&
				(error.code === "auth_required" || error.code === "unauthorized")
			) {
				setIssue("signIn");
				openWebLoginPrompt("app-store", { reauthenticate: error.code === "unauthorized" });
			} else {
				setIssue("failed");
			}
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	const message = issue
		? t(ISSUE_COPY_KEY[issue])
		: catalog.status === "unavailable" || catalog.status === "failed"
			? t(
					catalog.status === "unavailable"
						? "webAppInstall.unavailable"
						: "webAppInstall.failed",
				)
			: null;

	return (
		<div className="sync-dialog-overlay" style={{ zIndex: 99980 }}>
			<section
				ref={dialogRef}
				tabIndex={-1}
				className="sync-dialog-card web-app-install-link"
				role="dialog"
				aria-modal="true"
				aria-labelledby="web-app-install-title"
				data-testid="web-app-install-confirm"
				onKeyDown={(event) => {
					if (event.key === "Escape" && !busyRef.current) onClose();
				}}
			>
				<h3 id="web-app-install-title">{t("webAppInstall.title")}</h3>
				{product && <p><strong>{product.title}</strong>{product.description && <><br />{product.description}</>}</p>}
				{catalog.status === "loading" && <p role="status">{t("webAppInstall.loading")}</p>}
				{message && <p role="alert" data-testid="web-app-install-error">{message}</p>}
				<div className="sync-dialog-actions">
					{message && !busy && (
						<a href={shopUrl} data-testid="web-app-install-shop">{t("webAppInstall.shop")}</a>
					)}
					<button
						type="button"
						className="app-install-cancel-btn"
						data-testid="web-app-install-cancel"
						disabled={busy}
						onClick={onClose}
					>
						{t("webAppInstall.cancel")}
					</button>
					{catalog.status === "failed" && (
						<button
							type="button"
							className="app-install-confirm-btn"
							data-testid="web-app-install-retry"
							onClick={() => {
								setCatalog({ status: "loading" });
								setAttempt((value) => value + 1);
							}}
						>
							{t("common.retry")}
						</button>
					)}
					{catalog.status === "ready" && issue !== "notOwned" && (
						<button
							type="button"
							className="app-install-confirm-btn"
							data-testid="web-app-install-accept"
							disabled={busy}
							onClick={() => void confirm()}
						>
							{busy ? t("webAppInstall.checking") : installed ? t("webAppStore.open") : t("webAppInstall.accept")}
						</button>
					)}
				</div>
			</section>
		</div>
	);
}

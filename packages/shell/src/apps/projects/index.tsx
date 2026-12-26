import { Suspense, lazy } from "react";
import { appRegistry } from "../../lib/app-registry";
import { t } from "../../lib/i18n";
import { isWebMode } from "../../lib/web-runtime/web-assets";
import { useAppStore } from "../../stores/app";
import { PROJECT_APP_NAMES } from "./locales/projects";
import projectsIconSvg from "./projects-icon.svg?raw";

const ProjectsApp = lazy(() => import("./ProjectsApp"));
const WorkMonitor = lazy(() => import("./WorkMonitor"));
const web = isWebMode();

function ProjectsCenterArea() {
	return (
		<Suspense fallback={null}>
			{web ? <WorkMonitor app="projects" /> : <ProjectsApp />}
		</Suspense>
	);
}

appRegistry.register({
	id: "projects",
	get name() {
		return web ? t("workBoard.title") : "Dashboard";
	},
	names: web ? undefined : PROJECT_APP_NAMES,
	icon: web ? "📋" : "✦",
	iconSvg: web ? undefined : projectsIconSvg,
	builtIn: true,
	keepAlive: true,
	deferMountUntilActive: true,
	center: ProjectsCenterArea,
});
if (web) {
	appRegistry.register({
		id: "schedule",
		get name() {
			return t("workBoard.schedule");
		},
		icon: "📅",
		builtIn: true,
		keepAlive: true,
		deferMountUntilActive: true,
		center: () => (
			<Suspense fallback={null}>
				<WorkMonitor app="schedule" />
			</Suspense>
		),
	});
}
useAppStore.getState().bumpAppListVersion();

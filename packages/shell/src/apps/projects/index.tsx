import { Suspense, lazy } from "react";
import { appRegistry } from "../../lib/app-registry";
import { t } from "../../lib/i18n";
import { usesWebAgentCore } from "../../lib/web-runtime/web-assets";
import { useAppStore } from "../../stores/app";
import { PROJECT_APP_NAMES } from "./locales/projects";
import projectsIconSvg from "./projects-icon.svg?raw";

const ProjectsApp = lazy(() => import("./ProjectsApp"));
const WorkMonitor = lazy(() => import("./WorkMonitor"));

function ProjectsCenterArea() {
	return (
		<Suspense fallback={null}>
			{usesWebAgentCore() ? <WorkMonitor app="projects" /> : <ProjectsApp />}
		</Suspense>
	);
}

export function registerProjectsApp(): void {
	const web = usesWebAgentCore();
	appRegistry.register({
		id: "projects",
		get name() {
			return usesWebAgentCore() ? t("workBoard.title") : "Dashboard";
		},
		names: web ? undefined : PROJECT_APP_NAMES,
		icon: web ? "📋" : "✦",
		iconSvg: web ? undefined : projectsIconSvg,
		builtIn: true,
		keepAlive: true,
		deferMountUntilActive: true,
		center: ProjectsCenterArea,
	});
	if (web && !appRegistry.get("schedule")) {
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
}

registerProjectsApp();

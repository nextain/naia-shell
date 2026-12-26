import React from "react";
import { createRoot } from "react-dom/client";
import Clock from "../src/apps/clock/Clock";
import { ClockAlarmHost } from "../src/apps/clock/ClockAlarmHost";
import { useAppStore } from "../src/stores/app";
import { setLocale } from "../src/lib/i18n";
import "../src/styles/global.css";
useAppStore.setState({ activeApp: "clock" });
void setLocale("en").then(() =>
	createRoot(document.getElementById("root")!).render(
		<>
			<Clock />
			<ClockAlarmHost />
		</>,
	),
);

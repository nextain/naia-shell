import { useEffect, useState } from "react";
import { scaledFontSize } from "../lib/ui-font-scale";

declare const __BUILD_ID__: string;

interface SplashScreenProps {
	onDone: () => void;
	/** Gate: splash won't begin fading until this is true. Prevents premature dismiss. */
	ready?: boolean;
	minDuration?: number;
}

export function SplashScreen({
	onDone,
	ready = false,
	minDuration = 2000,
}: SplashScreenProps) {
	const [fading, setFading] = useState(false);
	const [minElapsed, setMinElapsed] = useState(false);

	// Track minimum display duration independently of readiness
	useEffect(() => {
		const t = setTimeout(() => setMinElapsed(true), minDuration);
		return () => clearTimeout(t);
	}, [minDuration]);

	// Start fade only when BOTH min duration has elapsed AND app is ready
	useEffect(() => {
		if (!minElapsed || !ready) return;
		setFading(true);
		const doneTimer = setTimeout(onDone, 500); // matches CSS fade duration
		return () => clearTimeout(doneTimer);
	}, [minElapsed, ready, onDone]);

	return (
		<output className={`splash-screen${fading ? " splash-screen--fade" : ""}`}>
			<div className="splash-content">
				<img src="/brand/naia-logo.png" alt="" className="splash-logo-mark" />
				<span className="splash-logo-text">Naia</span>
				<svg
					className="splash-wordmark"
					viewBox="0 0 156 52"
					aria-hidden="true"
				>
					<defs>
						<linearGradient id="naia-ink" x1="0%" y1="25%" x2="100%" y2="75%">
							<stop stopColor="#ebfaff" />
							<stop offset=".55" stopColor="#8fe4ff" />
							<stop offset="1" stopColor="#58efcf" />
						</linearGradient>
					</defs>
					<g
						fill="none"
						strokeWidth="8"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<path
							stroke="url(#naia-ink)"
							d="M7 45V10Q7 3 12 9L37 43Q41 48 41 41V7
							M81 31a14 14 0 1 1-28 0a14 14 0 1 1 28 0M81 17v28
							M97 20v25M141 31a14 14 0 1 1-28 0a14 14 0 1 1 28 0M141 17v22q0 6 7 6"
						/>
					</g>
					<path
						fill="#62f4de"
						d="M97 0Q98 5 104 7Q98 8 97 14Q96 8 90 7Q96 5 97 0"
					/>
				</svg>
				<div className="splash-loading" aria-hidden="true" />
			</div>
			<span
				aria-hidden="true"
				style={{
					position: "absolute",
					bottom: 8,
					right: 12,
					fontSize: scaledFontSize(10),
					color: "rgba(34,211,238,0.35)",
					fontFamily: "monospace",
					pointerEvents: "none",
					userSelect: "none",
				}}
			>
				{__BUILD_ID__}
			</span>
		</output>
	);
}

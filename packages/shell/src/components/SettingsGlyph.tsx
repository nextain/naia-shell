const glyphs = {
	profile: (
		<>
			<path d="M20 21v-2a7 7 0 0 0-7-7h-2a7 7 0 0 0-7 7v2 M16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0" />
		</>
	),
	brain: (
		<>
			<path d="M12 4a4 4 0 0 0-7 3 5 5 0 0 0-1 9 4 4 0 0 0 8 2V4a4 4 0 0 1 7 3 5 5 0 0 1 1 9 4 4 0 0 1-8 2 M5 7q0 3 3 3m11-3q0 3-3 3M4 16q2-2 4-1m12 1q-2-2-4-1" />
		</>
	),
	voice: (
		<>
			<path d="M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" />
		</>
	),
	avatar: (
		<>
			<path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M8.5 10v1m7-1v1m-7 4q3.5 3 7 0 M4 8q6 1 9-5" />
		</>
	),
	persona: (
		<>
			<path d="M21 11a9 8 0 0 1-9 8 10 10 0 0 1-4-1l-5 2 1.5-5A8 8 0 0 1 3 11a9 8 0 1 1 18 0M8 10h8m-8 4h5" />
		</>
	),
	memory: (
		<>
			<path d="M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2" />
		</>
	),
	knowledge: (
		<>
			<path d="M3 4q5-1 9 2 4-3 9-2v15q-5-1-9 2-4-3-9-2ZM12 6v15" />
		</>
	),
	skills: (
		<>
			<path d="M13 2 4 14h7l-1 8 10-12h-8Z" />
		</>
	),
	general: (
		<>
			<path d="M3 6h5m4 0h9M3 18h9m4 0h5M8 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0m4 12a2 2 0 1 0 4 0 2 2 0 0 0-4 0" />
		</>
	),
	overview: (
		<>
			<path d="M3 3h7v10H3zM14 3h7v6h-7zM3 17h7v4H3zM14 13h7v8h-7z" />
		</>
	),
	hearing: (
		<>
			<path d="M5 9a7 7 0 1 1 12 5c-2 2-2 7-6 7a4 4 0 0 1-4-4M9 9a3 3 0 0 1 6 0c0 3-4 3-4 6" />
		</>
	),
	vision: (
		<>
			<path d="M2 12Q12 -4 22 12Q12 28 2 12Z" />
			<circle cx="12" cy="12" r="3" />
		</>
	),
	display: (
		<>
			<rect x="3" y="4" width="18" height="13" rx="3" />
			<path d="M8 21h8m-4 0v-4" />
		</>
	),
	storage: (
		<>
			<ellipse cx="12" cy="5" rx="8" ry="3" />
			<path d="M4 5v14c0 4 16 4 16 0V5m-16 7c0 4 16 4 16 0" />
		</>
	),
	local: (
		<>
			<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
			<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
		</>
	),
	back: (
		<>
			<path d="m15 5-7 7 7 7" />
		</>
	),
	next: (
		<>
			<path d="m9 5 7 7-7 7" />
		</>
	),
	dark: (
		<>
			<path d="M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z" />
		</>
	),
	light: (
		<>
			<circle cx="12" cy="12" r="4" />
			<path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1" />
		</>
	),
};

export function SettingsGlyph({ name }: { name: keyof typeof glyphs }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			width="21"
			height="21"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.7"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			{glyphs[name]}
		</svg>
	);
}

const strokes: Record<string, string> = {
	lofi: "M3 15v-3a9 9 0 0 1 18 0v3M3 13h4v7H5a2 2 0 0 1-2-2zm18 0h-4v7h2a2 2 0 0 0 2-2z",
	kpop: "m12 2 3 6.5 7 1-5 5 1.2 7-6.2-3.2-6.2 3.2L7 14.5l-5-5 7-1z",
	jpop: "M12 11C4-2 20-2 12 11ZM12 13C4 26 20 26 12 13ZM11 12C-2 4-2 20 11 12ZM13 12C26 4 26 20 13 12Z",
	rain: "M6 14a4 4 0 0 1 0-8a6 6 0 0 1 11 1a4 4 0 1 1 1 8M9 13l-3 6m8-6-4 9m8-5-2 4",
	ghibli: "M4 17C2 6 10 8 20 3c2 13-6 19-16 14Zm-2 4L15 10",
	jazz: "M4 9h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zm13 1h2a3 3 0 1 1 0 6h-2M7 6V4m4 2V2m4 4V4",
	classical: "M3 9h18L12 3 3 9Zm3 3v6m4-6v6m4-6v6m4-6v6M3 21h18",
	nature: "M12 2 5 12h3l-5 6h18l-5-6h3L12 2Zm0 16v4",
	ambient: "M2 13c4-9 6 9 10 0s6 9 10 0M3 7c4-6 6 6 10 0s5 6 8 0M5 19h14",
	synthwave: "M3 10a9 9 0 0 1 18 0M2 12h20M3 16h18M8 12l-4 9m12-9 4 9m-8-9v9",
	bossa: "M2 16h20M5 13a7 7 0 0 1 14 0M4 20h16M12 2v1M3 5l2 2m16-2-2 2",
	piano: "M3 4h18v16H3zM9 4v16m6-16v16M7 4v8h3V4m4 0v8h3V4",
	meditation:
		"M12 18C5 13 8 7 12 3c4 4 7 10 0 15ZM12 20C6 20 2 16 2 9l5 2m5 9c6 0 10-4 10-11l-5 2",
	celtic:
		"M2 20h20M4 20V7h5v13m6 0V7h5v13M4 7l2.5-5L9 7m6 0 2.5-5L20 7M9 11h6m-4 9v-4h2v4",
	darkacademia: "M12 7Q7 4 2 5v14q5-1 10 2 5-3 10-2V5q-5-1-10 2Zm0 0v14",
	kdrama: "M3 5h18v15H3zM3 10h18M8 5l-3 5m9-5-3 5m9-5-3 5m-7 3 5 2.5-5 2.5z",
	"new-age": "m10 3 2 7 7 2-7 2-2 7-2-7-6-2 6-2zM19 2v5m-2-2h5",
	citypop:
		"M2 21h20M4 21V9h6v12m0-16h6v16m0-10h4v10M7 12v1m6-5v1m0 3v1m-6 3v1m6-1v1",
};

export function GenreGlyph({ id }: { id: string }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			width="24"
			height="24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.7"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d={strokes[id]} />
		</svg>
	);
}

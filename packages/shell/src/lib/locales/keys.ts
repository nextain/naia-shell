// 영어 기본 표와 지연 로딩되는 영어 보조 표의 키를 합친 타입이다.
export type TranslationKey =
	| keyof typeof import("./en").default
	| keyof typeof import("./ollama-en").default
	| keyof typeof import("./g1d-en").default
	| keyof typeof import("./parity-en").default;

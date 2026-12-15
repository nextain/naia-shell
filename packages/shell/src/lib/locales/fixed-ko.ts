import { KIOSK_AGENTS_MD_SOURCE } from "./kiosk-agents-md";
// Fixed Korean strings for speech and kiosk data. The full ko locale reuses this table.
const fixedKorean = {
	"kiosk.legacyPair.webFrom": "이번 IR 키오스크는 웹판에서",
	"kiosk.legacyPair.webTo": "이번 IR 시연은 웹판에서",
	"kiosk.legacyPair.scopeFrom": "시연 화면의 기능은 이 키오스크 범위와 연결된 것부터 안내합니다.",
	"kiosk.legacyPair.scopeTo": "시연 화면의 기능은 이번 시연 범위에 든 것부터 안내합니다.",
	"kiosk.agentsMd": KIOSK_AGENTS_MD_SOURCE,
	"kiosk.agentsMd.section4Heading": "\n## 4. 웹판에서 할 수 있는 일과 없는 일",
	"kiosk.rulesMd": "# 대답 및 근거 규칙 (Response Rules)\n\n1. **공개 지식 우선 확인**: 넥스테인·나이아·제품·기술·비전 질문에는 반드시 `knowledge/*.md` 공개 지식 원고를 먼저 조회합니다.\n2. **근거·기준일 보존**: 지식 카드에 적힌 기준일은 보존하되, 대답 글에 파일 이름·근거 줄을 쓰지 않습니다.\n3. **계획과 사실 구분**: 로드맵·향후 일정은 현재 완료된 사실과 구분하여 계획으로 안내합니다.\n4. **비공개 정보 추측 금지**: 원고에 없는 내부 수치·열쇠·비공개 주소는 추측하거나 만들어 내지 않습니다.\n",
	"kiosk.legacyWebIntro": "# 웹판 브라우저 입구\n\n설치 없이 웹에서 쓸 수 있나요라는 질문에 답하면, 웹판은 가벼운 사용자가 **설치 없이 브라우저에서 시작**하는 기본 입구이며 웹판과 이번 시연의 지원 범위를 구분해 안내합니다. 휴대폰 화면 배치와 파일 탐색기, 기억 내보내기 등이 개발되었습니다. 2026년 11월 기준 웹판 0.2.5는 핵심 기능 개발을 마치고 공개 전 마무리 단계입니다. 이번 IR 시연은 웹판에서 시연 전용 계정과 준비된 회사 지식을 사용하는 구성입니다. 일반 서비스 전체의 공개 출시나 모든 데스크톱 명령 지원을 뜻하지 않습니다. 시연 화면의 기능은 이번 시연 범위에 든 것부터 안내합니다.\n",
	"kiosk.sourceLabel": "넥스테인·나이아 공개 지식",
	"kiosk.detectOld.keepBasis": "**근거와 기준일**을 보존하고",
	"kiosk.detectOld.personaHeading": "## 1. 지나가 누구인가",
	"kiosk.detectOld.sourceLine": "출처(`knowledge/*.md`)를 대답 근거로 남깁니다",
	"speech.reading.word.nextain": "넥스테인",
	"speech.reading.word.naia": "나이아",
	"speech.reading.word.ai": "에이아이",
	"speech.reading.word.ir": "아이알",
	"speech.reading.word.gpu": "지피유",
	"speech.reading.word.webgpu": "웹지피유",
	"speech.reading.word.web": "웹",
	"speech.reading.word.pc": "피씨",
	"speech.reading.word.pdf": "피디에프",
	"speech.reading.word.tts": "티티에스",
	"speech.reading.word.api": "에이피아이",
	"speech.reading.word.app": "앱",
	"speech.reading.letter.a": "에이",
	"speech.reading.letter.b": "비",
	"speech.reading.letter.c": "씨",
	"speech.reading.letter.d": "디",
	"speech.reading.letter.e": "이",
	"speech.reading.letter.f": "에프",
	"speech.reading.letter.g": "지",
	"speech.reading.letter.h": "에이치",
	"speech.reading.letter.i": "아이",
	"speech.reading.letter.j": "제이",
	"speech.reading.letter.k": "케이",
	"speech.reading.letter.l": "엘",
	"speech.reading.letter.m": "엠",
	"speech.reading.letter.n": "엔",
	"speech.reading.letter.o": "오",
	"speech.reading.letter.p": "피",
	"speech.reading.letter.q": "큐",
	"speech.reading.letter.r": "알",
	"speech.reading.letter.s": "에스",
	"speech.reading.letter.t": "티",
	"speech.reading.letter.u": "유",
	"speech.reading.letter.v": "브이",
	"speech.reading.letter.w": "더블유",
	"speech.reading.letter.x": "엑스",
	"speech.reading.letter.y": "와이",
	"speech.reading.letter.z": "지",
} as const;

export default fixedKorean;
export type KoTranslationKey = keyof typeof fixedKorean;

/** Fixed lookup for speech and saved kiosk content, also used by the web worker. */
export function tKo(key: KoTranslationKey): string {
	if (!Object.prototype.hasOwnProperty.call(fixedKorean, key)) {
		throw new Error(`missing_ko_translation:${key}`);
	}
	return fixedKorean[key];
}

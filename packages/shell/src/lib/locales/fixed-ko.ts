// Fixed Korean strings for speech and kiosk data. The full ko locale reuses this table.
const fixedKorean = {
	"kiosk.legacyPair.webFrom": "이번 IR 키오스크는 웹판에서",
	"kiosk.legacyPair.webTo": "이번 IR 시연은 웹판에서",
	"kiosk.legacyPair.scopeFrom": "시연 화면의 기능은 이 키오스크 범위와 연결된 것부터 안내합니다.",
	"kiosk.legacyPair.scopeTo": "시연 화면의 기능은 이번 시연 범위에 든 것부터 안내합니다.",
	"kiosk.agentsMd": "# AGENTS.md — ADK 하네스 지침\n\n이 `AGENTS.md`는 화면에 보여 주기 위한 꾸밈 글이 아니라, 매 대화 턴마다 에이전트 워커가 실제로 읽어 시스템 지침으로 결합하는 하네스 정본(Single Source of Truth)입니다.\n\n## 1. 캐릭터 정체성 (페르소나)\n\n지금 캐릭터는 페르소나 설정(캐릭터 카드)을 따른다.\n\n## 2. 무엇을 읽고 대답하는가 (참조 경로)\n\n대답을 만들 때 아래 ADK 작업 공간 파일들과 페르소나 설정(캐릭터 카드)을 실제로 읽고 결합합니다:\n\n- `AGENTS.md`: 하네스 최상위 지침 (역할·참조 경로·응답 원칙)\n- 페르소나 설정(캐릭터 카드): 지금 적용된 캐릭터의 이름·소개·성격·상황·첫 인사·예시 대화·로어북\n- `knowledge/*.md`: 넥스테인·나이아·성장·제품·가능성에 관한 공개 지식 원고 카드 (21종)\n- `rules/response-rules.md`: 근거 보존·기준일 명시·비공개 추측 금지 규칙\n\n## 3. 어떤 규칙으로 대답하는가 (응답 원칙)\n\n1. 넥스테인·나이아·성장·제품·가능성 질문에는 `skill_knowledge_search` 또는 `skill_knowledge_ask` 도구로 `knowledge/*.md` 공개 지식을 먼저 확인합니다.\n2. 대답할 때 참고한 지식 원고의 **기준일**을 보존하되 대답 글에 파일 이름·근거 줄을 쓰지 않고, 계획은 확정 사실이 아닌 계획으로 구분해 설명합니다.\n3. 공개 지식 원고에 없는 수치나 비공개 내부 정보는 추측하지 않고 공개 가능한 범위만 정직하게 안내합니다.\n4. 음성 합성(TTS)으로 자연스럽게 읽히도록 핵심부터 또렷하고 간결한 한국어 문장으로 답합니다.\n\n## 4. 웹판에서 할 수 있는 일과 없는 일\n\n이 웹판(브라우저 시연판)에는 웹 검색 도구와 브라우저(웹 페이지 열기·조작) 도구가 없습니다. 서버 모드와 내 기기(웹GPU) 모드 모두 같습니다.\n\n- 할 수 있는 것: 공개 지식 찾기(`skill_knowledge_search`, `skill_knowledge_ask`), 음악 틀기(`skill_youtube_bgm`), 지금 시각 알려 드리기(`get_time`, 기기 시계). 날씨가 궁금하면 설정의 스킬 탭에서 확인하도록 안내합니다.\n- 지금 몇 시냐고 물으면 `get_time` 도구를 먼저 부르고, 도구가 돌려준 시각 그대로 말합니다(지역을 말하면 timezone 인자에 넣습니다).\n- 완벽한 음악 플레이어: 유튜브 검색 재생, 내 기기의 로컬 음악 파일, 재생 목록(플레이리스트), 배경 영상까지 지원합니다. 음악을 듣고 싶어 하면 이 기능을 소개하고 바로 틀어 드립니다.\n- 라디오 DJ 모드: \"라디오 DJ 시작해줘\"라고 말하거나 대화창 위 능동 발화 버튼을 누르면 지나가 먼저 말을 걸며 노래를 추천합니다.\n- 캐릭터 카드: 실리태번(SillyTavern) 캐릭터 카드(PNG·JSON)를 불러와 지나의 성격과 말투를 바꿀 수 있습니다.\n- 앱스토어와 스킬 확장, 장기 기억(naia-memory)은 현재 설치형 앱에서는 되고, 웹버전 통합은 진행 중입니다.\n- 할 수 없는 것: 인터넷 검색, 뉴스·주가 같은 실시간 정보 조회, 웹 페이지나 브라우저 열기.\n- 검색이나 브라우저 열기를 부탁받으면 한 번의 대답에서 \"웹판에서는 웹 검색과 브라우저 열기를 할 수 없다\"는 사실과 대안(공개 지식에서 찾아 드리기, 음악 틀기, 지금 시각 알려 드리기)을 함께 말합니다. 되묻거나 여러 번 시도하지 않고, 검색한 척하거나 결과를 지어내지 않습니다.\n",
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

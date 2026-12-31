/**
 * 풀잎TTS (PulipTTS) — Pure JS Korean Normalizer + G2P + tiny-voca Token Encoder
 * Zero Pyodide, zero MeCab dictionary (~15KB standalone).
 * Exact token inventory matches tiny_voca.vocab.UNIFIED_VOCAB (142 tokens, 0..141).
 */

(function (globalScope) {
  "use strict";

  // Exact mapping for Korean NFD Jamo inside UNIFIED_VOCAB (indices 76..141)
  // Leading consonants (U+1100..U+1112 excluding silent ㅇ U+110B)
  const CHO_MAP = new Map();
  let nextId = 76;
  for (let cp = 0x1100; cp <= 0x1112; cp++) {
    if (cp === 0x110b) continue; // silent initial ㅇ is stripped
    CHO_MAP.set(cp, nextId++);
  }
  // Vowels (U+1161..U+1175) -> 94..114
  const JUNG_MAP = new Map();
  for (let cp = 0x1161; cp <= 0x1175; cp++) {
    JUNG_MAP.set(cp, nextId++);
  }
  // Trailing consonants (U+11A8..U+11C2, keeps final ㅇ U+11BC) -> 115..141
  const JONG_MAP = new Map();
  for (let cp = 0x11a8; cp <= 0x11c2; cp++) {
    JONG_MAP.set(cp, nextId++);
  }

  const SPECIAL_ID = {
    "<pad>": 0,
    "<bos>": 1,
    "<eos>": 2,
    "<sp>": 3,
    "<unk>": 4,
    ",": 5,
    ".": 6,
    "?": 7,
    "!": 8,
    ";": 9,
    ":": 10,
    '"': 11,
    "'": 12,
    "(": 13,
    ")": 14,
    "—": 15,
    "…": 16,
  };

  // Standard Hangul composition tables
  const CHO_LIST = ["ㄱ","ㄲ","ㄴ","ㄷ","ㄸ","ㄹ","ㅁ","ㅂ","ㅃ","ㅅ","ㅆ","ㅇ","ㅈ","ㅉ","ㅊ","ㅋ","ㅌ","ㅍ","ㅎ"];
  const JUNG_LIST = ["ㅏ","ㅐ","ㅑ","ㅒ","ㅓ","ㅔ","ㅕ","ㅖ","ㅗ","ㅘ","ㅙ","ㅚ","ㅛ","ㅜ","ㅝ","ㅞ","ㅟ","ㅠ","ㅡ","ㅢ","ㅣ"];
  const JONG_LIST = ["","ㄱ","ㄲ","ㄳ","ㄴ","ㄵ","ㄶ","ㄷ","ㄹ","ㄺ","ㄻ","ㄼ","ㄽ","ㄾ","ㄿ","ㅀ","ㅁ","ㅂ","ㅄ","ㅅ","ㅆ","ㅇ","ㅈ","ㅊ","ㅋ","ㅌ","ㅍ","ㅎ"];

  function decomposeSyllable(ch) {
    const code = ch.charCodeAt(0);
    if (code < 0xac00 || code > 0xd7a3) return null;
    const offset = code - 0xac00;
    return [
      Math.floor(offset / 588),
      Math.floor((offset % 588) / 28),
      offset % 28,
    ];
  }

  function composeSyllable(cho, jung, jong) {
    return String.fromCharCode(0xac00 + cho * 588 + jung * 28 + jong);
  }

  // English acronyms & everyday loanwords -> spoken Korean Hangul
  const ACRONYMS = {
    AI: "에이아이", TTS: "티티에스", ASR: "에이에스알", LLM: "엘엘엠",
    ONNX: "오엔엔엑스", WASM: "와즘", API: "에이피아이", SDK: "에스디케이",
    URL: "유알엘", URI: "유알아이", HTTP: "에이치티티피", HTTPS: "에이치티티피에스",
    HTML: "에이치티엠엘", CSS: "씨에스에스", JS: "제이에스", TS: "티에스",
    JSON: "제이슨", CSV: "씨에스브이", XML: "엑스엠엘", SQL: "에스큐엘",
    CPU: "씨피유", GPU: "지피유", NPU: "엔피유", RAM: "램",
    ROM: "롬", SSD: "에스에스디", HDD: "에이치디디", OS: "오에스",
    PC: "피씨", UI: "유아이", UX: "유엑스", IT: "아이티",
    USB: "유에스비", HDMI: "에이치디엠아이", LED: "엘이디", OLED: "올레드",
    OK: "오케이", TV: "티비", SNS: "에스엔에스", QR: "큐알",
    ID: "아이디", IP: "아이피", VPN: "브이피엔", FAQ: "에프에이큐",
    DIY: "디아이와이", GPT: "지피티", STT: "에스티티", RAG: "래그",
    DSP: "디에스피", CLI: "씨엘아이", GUI: "지유아이", IDE: "아이디이",
    DNS: "디엔에스", LAN: "랜", SSL: "에스에스엘", TLS: "티엘에스",
    JWT: "제이더블유티", AWS: "에이더블유에스", GCP: "지씨피", YAML: "야믈",
    TOML: "토믈", SVG: "에스브이지", OGG: "오지지", FLAC: "플랙",
    MKV: "엠케이브이", FPS: "에프피에스", RPG: "알피지", NPC: "엔피씨",
    BGM: "비지엠", OST: "오에스티", VIP: "브이아이피", ATM: "에이티엠",
    GPS: "지피에스", CCTV: "씨씨티비", BBQ: "비비큐", MVP: "엠브이피",
    CEO: "씨이오", CTO: "씨티오", CFO: "씨에프오", HR: "에이치알",
    PR: "피알", QA: "큐에이", PM: "오후", DM: "디엠",
    BPM: "비피엠", DPI: "디피아이", RGB: "알지비", HDR: "에이치디알",
    HD: "에이치디", FHD: "풀에이치디", QHD: "큐에이치디", UHD: "유에이치디",
    VR: "브이알", AR: "에이알", XR: "엑스알", IOT: "아이오티",
    ASMR: "에이에스엠알", VLOG: "브이로그", MBTI: "엠비티아이", KTX: "케이티엑스",
    SRT: "에스알티", RSS: "알에스에스", TOS: "티오에스", PDF: "피디에프",
    PNG: "피엔지", JPG: "제이피지", JPEG: "제이펙", GIF: "지아이에프",
    MP3: "엠피쓰리", MP4: "엠피포", WAV: "웨이브", MB: "메가바이트",
    GB: "기가바이트", KB: "킬로바이트", TB: "테라바이트", INT8: "인트 에이트",
    INT4: "인트 포", FP32: "에프피 삼십이", FP16: "에프피 십육", HZ: "헤르츠",
    KHZ: "킬로헤르츠", MHZ: "메가헤르츠", GHZ: "기가헤르츠", MS: "밀리초",
    DB: "데시벨", KV: "킬로볼트", CM: "센티미터", MM: "밀리미터",
    KM: "킬로미터", ML: "밀리리터", KG: "킬로그램", MG: "밀리그램",
    AM: "오전", KST: "한국 시간", UTC: "유티씨", SK: "에스케이",
    LG: "엘지", KT: "케이티", CJ: "씨제이", GS: "지에스",
    NH: "엔에이치", IBK: "아이비케이", KDB: "케이디비", SKT: "에스케이티",
    LGU: "엘지유", HMM: "에이치엠엠", POSCO: "포스코", KBS: "케이비에스",
    MBC: "엠비씨", SBS: "에스비에스", EBS: "이비에스", TVN: "티비엔",
    JTBC: "제이티비씨", YTN: "와이티엔", CGV: "씨지브이", CU: "씨유",
    NC: "엔씨", KRX: "케이알엑스", LH: "엘에이치", SH: "에스에이치",
    SM: "에스엠", YG: "와이지", JYP: "제이와이피", HYBE: "하이브",
    KFC: "케이에프씨", BHC: "비에이치씨",
  };

  const LOANWORDS = {
    webassembly: "웹어셈블리", javascript: "자바스크립트", typescript: "타입스크립트", python: "파이썬",
    rust: "러스트", github: "깃허브", google: "구글", chrome: "크롬",
    safari: "사파리", edge: "엣지", firefox: "파이어폭스", windows: "윈도우",
    linux: "리눅스", mac: "맥", android: "안드로이드", iphone: "아이폰",
    ipad: "아이패드", youtube: "유튜브", discord: "디스코드", twitch: "트위치",
    vtuber: "버튜버", streaming: "스트리밍", browser: "브라우저", server: "서버",
    client: "클라이언트", local: "로컬", cloud: "클라우드", model: "모델",
    voice: "보이스", audio: "오디오", sound: "사운드", demo: "데모",
    test: "테스트", update: "업데이트", version: "버전", download: "다운로드",
    upload: "업로드", install: "설치", setup: "셋업", setting: "세팅",
    config: "컨피그", script: "스크립트", file: "파일", folder: "폴더",
    data: "데이터", dataset: "데이터셋", cache: "캐시", login: "로그인",
    logout: "로그아웃", profile: "프로필", page: "페이지", link: "링크",
    button: "버튼", menu: "메뉴", tab: "탭", list: "리스트",
    card: "카드", web: "웹", app: "앱", site: "사이트",
    chat: "챗", bot: "봇", wifi: "와이파이", bluetooth: "블루투스",
    email: "이메일", mail: "메일", code: "코드", open: "오픈",
    source: "소스", free: "프리", pro: "프로", mini: "미니",
    tiny: "타이니", micro: "마이크로", hello: "헬로", hi: "하이",
    bye: "바이", thanks: "땡스", thank: "땡크", ok: "오케이",
    okay: "오케이", yes: "예스", no: "노", good: "굿",
    nice: "나이스", cool: "쿨", wow: "와우", sorry: "쏘리",
    please: "플리즈", coffee: "커피", americano: "아메리카노", latte: "라떼",
    espresso: "에스프레소", tea: "티", juice: "주스", cider: "사이다",
    cola: "콜라", cake: "케이크", pasta: "파스타", salad: "샐러드",
    pizza: "피자", burger: "버거", sandwich: "샌드위치", cookie: "쿠키",
    chocolate: "초콜릿", ice: "아이스", cream: "크림", cheese: "치즈",
    butter: "버터", sugar: "슈가", game: "게임", stage: "스테이지",
    level: "레벨", boss: "보스", item: "아이템", skill: "스킬",
    quest: "퀘스트", point: "포인트", score: "스코어", rank: "랭크",
    bonus: "보너스", event: "이벤트", music: "뮤직", song: "송",
    video: "비디오", movie: "무비", drama: "드라마", radio: "라디오",
    photo: "포토", image: "이미지", camera: "카메라", screen: "스크린",
    display: "디스플레이", monitor: "모니터", keyboard: "키보드", mouse: "마우스",
    mic: "마이크", speaker: "스피커", bus: "버스", taxi: "택시",
    subway: "서브웨이", train: "트레인", cafe: "카페", studio: "스튜디오",
    office: "오피스", hotel: "호텔", camping: "캠핑", shopping: "쇼핑",
    delivery: "딜리버리", coupon: "쿠폰", member: "멤버", premium: "프리미엄",
    notice: "노티스", alarm: "알람", timer: "타이머", calendar: "캘린더",
    memo: "메모", note: "노트", diary: "다이어리", book: "북",
    comic: "코믹", anime: "애니메", character: "캐릭터", cute: "큐트",
    star: "스타", heart: "하트", smile: "스마일", healing: "힐링",
    routine: "루틴", hobby: "하비", stress: "스트레스", condition: "컨디션",
    energy: "에너지", power: "파워", speed: "스피드", pitch: "피치",
    tone: "톤", style: "스타일", quality: "퀄리티", error: "에러",
    bug: "버그", fix: "픽스", push: "푸시", pull: "풀",
    merge: "머지", commit: "커밋", branch: "브랜치", repo: "레포",
    docker: "도커", node: "노드", react: "리액트", vue: "뷰",
    vite: "바이트", npm: "엔피엠", pip: "핍", uv: "유브이",
    cuda: "쿠다", pytorch: "파이토치", onnx: "오엔엔엑스", transformer: "트랜스포머",
    whisper: "위스퍼", pulip: "풀잎", purip: "풀잎", friend: "프렌드",
    my: "마이", your: "유어", our: "아워", we: "위",
    you: "유", me: "미", he: "히", she: "쉬",
    this: "디스", that: "댓", the: "더", and: "앤드",
    but: "벗", with: "위드", from: "프롬", new: "뉴",
    old: "올드", big: "빅", small: "스몰", all: "올",
    one: "원", two: "투", three: "쓰리", four: "포",
    five: "파이브", six: "식스", seven: "세븐", eight: "에이트",
    nine: "나인", ten: "텐", zero: "제로", hundred: "헌드레드",
    apps: "앱스", tests: "테스트", items: "아이템즈", files: "파일즈",
    bugs: "벅스", notes: "노트", songs: "송즈", books: "북스",
    links: "링크스", words: "워즈", days: "데이즈", coupang: "쿠팡",
    kakaobank: "카카오뱅크", kakaopay: "카카오페이", kakaotalk: "카카오톡", kakaomap: "카카오맵",
    naverpay: "네이버페이", hyundai: "현대", kia: "기아", genesis: "제네시스",
    lotte: "롯데", hanwha: "한화", doosan: "두산", shinsegae: "신세계",
    emart: "이마트", homeplus: "홈플러스", oliveyoung: "올리브영", daiso: "다이소",
    musinsa: "무신사", ably: "에이블리", zigzag: "지그재그", kurly: "컬리",
    marketkurly: "마켓컬리", toss: "토스", tossbank: "토스뱅크", baemin: "배민",
    yogiyo: "요기요", daangn: "당근", karrot: "당근", zipbang: "직방",
    yanolja: "야놀자", yeogi: "여기어때", kream: "크림", tmon: "티몬",
    wemakeprice: "위메프", ssg: "쓱", gmarket: "지마켓", auction: "옥션",
    kyobo: "교보", yes24: "예스이십사", aladin: "알라딘", shinhan: "신한",
    woori: "우리", hana: "하나", kookmin: "국민", nonghyup: "농협",
    kbank: "케이뱅크", dunamu: "두나무", upbit: "업비트", bithumb: "빗썸",
    celltrion: "셀트리온", posco: "포스코", hyosung: "효성", amorepacific: "아모레퍼시픽",
    innisfree: "이니스프리", etude: "에뛰드", nongshim: "농심", ottogi: "오뚜기",
    samyang: "삼양", orion: "오리온", binggrae: "빙그레", parisbaguette: "파리바게뜨",
    touslesjours: "뚜레쥬르", starbucks: "스타벅스", twosome: "투썸", ediya: "이디야",
    megacoffee: "메가커피", compose: "컴포즈", paiks: "빽다방", lotteria: "롯데리아",
    momstouch: "맘스터치", megabox: "메가박스", lottecinema: "롯데시네마", watcha: "왓챠",
    wavve: "웨이브", tving: "티빙", melon: "멜론", genie: "지니",
    flo: "플로", nexon: "넥슨", krafton: "크래프톤", netmarble: "넷마블",
    smilegate: "스마일게이트", ncsoft: "엔씨소프트", pearlabyss: "펄어비스", devsisters: "데브시스터즈",
    shiftup: "시프트업", com2us: "컴투스", neowiz: "네오위즈", webzen: "웹젠",
    hybe: "하이브", starship: "스타쉽", koreanair: "대한항공", asiana: "아시아나",
    jejuair: "제주항공", jinair: "진에어", tway: "티웨이", socar: "쏘카",
    tmap: "티맵", korail: "코레일", friends: "프렌즈", best: "베스트",
    bestie: "베스티", family: "패밀리", mom: "맘", dad: "대드",
    baby: "베이비", kid: "키드", kids: "키즈", girl: "걸",
    girls: "걸즈", boy: "보이", boys: "보이즈", woman: "우먼",
    man: "맨", sister: "시스터", brother: "브라더", partner: "파트너",
    team: "팀", leader: "리더", fan: "팬", guest: "게스트",
    host: "호스트", owner: "오너", user: "유저", users: "유저즈",
    creator: "크리에이터", developer: "디벨로퍼", designer: "디자이너", player: "플레이어",
    streamer: "스트리머", viewer: "뷰어", artist: "아티스트", writer: "라이터",
    reader: "리더", student: "스튜던트", teacher: "티처", doctor: "닥터",
    nurse: "너스", pilot: "파일럿", chef: "셰프", barista: "바리스타",
    idol: "아이돌", hero: "히어로", villain: "빌런", wizard: "위자드",
    knight: "나이트", princess: "프린세스", prince: "프린스", king: "킹",
    queen: "퀸", cat: "캣", dog: "독", puppy: "퍼피",
    kitty: "키티", bunny: "버니", bear: "베어", fox: "폭스",
    wolf: "울프", panda: "판다", bird: "버드", angel: "엔젤",
    fairy: "페어리", ghost: "고스트", monster: "몬스터", dragon: "드래곤",
    love: "러브", like: "라이크", miss: "미스", kiss: "키스",
    hug: "허그", welcome: "웰컴", congrats: "콩그레츠", cheers: "치어스",
    fighter: "파이터", fighting: "파이팅", excuse: "익스큐즈", maybe: "메이비",
    really: "리얼리", super: "슈퍼", ultra: "울트라", mega: "메가",
    very: "베리", much: "머치", more: "모어", less: "레스",
    happy: "해피", lucky: "럭키", funny: "퍼니", sweet: "스위트",
    lovely: "러블리", pretty: "프리티", beauty: "뷰티", handsome: "핸섬",
    smart: "스마트", genius: "지니어스", brave: "브레이브", calm: "캄",
    chill: "칠", cozy: "코지", soft: "소프트", warm: "웜",
    cold: "콜드", hot: "핫", fresh: "프레시", clean: "클린",
    clear: "클리어", bright: "브라이트", dark: "다크", deep: "딥",
    light: "라이트", heavy: "헤비", fast: "패스트", slow: "슬로우",
    quick: "퀵", easy: "이지", hard: "하드", simple: "심플",
    real: "리얼", fake: "페이크", true: "트루", false: "폴스",
    right: "라이트", left: "레프트", wrong: "롱", safe: "세이프",
    ready: "레디", busy: "비지", tired: "타이어드", sleepy: "슬리피",
    hungry: "헝그리", angry: "앵그리", crazy: "크레이지", weird: "위어드",
    perfect: "퍼펙트", great: "그레이트", awesome: "어썸", amazing: "어메이징",
    fantastic: "판타스틱", wonderful: "원더풀", special: "스페셜", unique: "유니크",
    basic: "베이직", classic: "클래식", modern: "모던", retro: "레트로",
    vintage: "빈티지", natural: "내추럴", normal: "노멀", random: "랜덤",
    secret: "시크릿", magic: "매직", mystery: "미스터리", dream: "드림",
    hope: "호프", wish: "위시", luck: "럭", peace: "피스",
    laugh: "래프", mood: "무드", vibe: "바이브", feeling: "필링",
    emotion: "이모션", memory: "메모리", moment: "모먼트", story: "스토리",
    future: "퓨처", today: "투데이", tomorrow: "투모로우", yesterday: "예스터데이",
    tonight: "투나잇", morning: "모닝", noon: "눈", afternoon: "애프터눈",
    evening: "이브닝", night: "나잇", midnight: "미드나잇", weekend: "위켄드",
    week: "위크", month: "먼스", year: "이어", holiday: "홀리데이",
    vacation: "베케이션", season: "시즌", spring: "스프링", summer: "서머",
    autumn: "오텀", winter: "윈터", monday: "먼데이", tuesday: "튜즈데이",
    wednesday: "웬즈데이", thursday: "서스데이", friday: "프라이데이", saturday: "새터데이",
    sunday: "선데이", weather: "웨더", sunny: "써니", rainy: "레이니",
    cloudy: "클라우디", snowy: "스노위", windy: "윈디", rain: "레인",
    snow: "스노우", wind: "윈드", sky: "스카이", sun: "선",
    moon: "문", rainbow: "레인보우", thunder: "썬더", ocean: "오션",
    sea: "씨", beach: "비치", river: "리버", lake: "레이크",
    island: "아일랜드", mountain: "마운틴", forest: "포레스트", tree: "트리",
    flower: "플라워", leaf: "리프", garden: "가든", park: "파크",
    sunset: "선셋", sunrise: "선라이즈", red: "레드", blue: "블루",
    green: "그린", yellow: "옐로우", pink: "핑크", purple: "퍼플",
    orange: "오렌지", black: "블랙", white: "화이트", gray: "그레이",
    grey: "그레이", brown: "브라운", gold: "골드", silver: "실버",
    mint: "민트", navy: "네이비", beige: "베이지", ivory: "아이보리",
    coral: "코랄", skyblue: "스카이블루", food: "푸드", meal: "밀",
    breakfast: "브렉퍼스트", lunch: "런치", dinner: "디너", brunch: "브런치",
    snack: "스낵", dessert: "디저트", drink: "드링크", water: "워터",
    milk: "밀크", soda: "소다", lemonade: "레모네이드", smoothie: "스무디",
    shake: "셰이크", mocha: "모카", cappuccino: "카푸치노", matcha: "말차",
    cocoa: "코코아", wine: "와인", beer: "비어", cocktail: "칵테일",
    whiskey: "위스키", champagne: "샴페인", bread: "브레드", toast: "토스트",
    croissant: "크루아상", bagel: "베이글", waffle: "와플", pancake: "팬케이크",
    muffin: "머핀", donut: "도넛", doughnut: "도넛", pudding: "푸딩",
    jelly: "젤리", candy: "캔디", icecream: "아이스크림", yogurt: "요거트",
    honey: "허니", vanilla: "바닐라", strawberry: "스트로베리", banana: "바나나",
    apple: "애플", grape: "그레이프", peach: "피치", cherry: "체리",
    lemon: "레몬", mango: "망고", berry: "베리", tomato: "토마토",
    potato: "포테이토", onion: "어니언", garlic: "갈릭", pepper: "페퍼",
    salt: "솔트", sauce: "소스", soup: "수프", steak: "스테이크",
    chicken: "치킨", bacon: "베이컨", ham: "햄", sausage: "소시지",
    egg: "에그", rice: "라이스", noodle: "누들", ramen: "라멘",
    sushi: "스시", curry: "커리", taco: "타코", hotdog: "핫도그",
    popcorn: "팝콘", chip: "칩", chips: "칩스", fork: "포크",
    spoon: "스푼", knife: "나이프", cup: "컵", mug: "머그",
    glass: "글라스", plate: "플레이트", bottle: "보틀", home: "홈",
    house: "하우스", room: "룸", kitchen: "키친", bedroom: "베드룸",
    bathroom: "배스룸", balcony: "발코니", door: "도어", window: "윈도우",
    table: "테이블", chair: "체어", desk: "데스크", sofa: "소파",
    bed: "베드", pillow: "필로우", blanket: "블랭킷", lamp: "램프",
    mirror: "미러", shower: "샤워", towel: "타월", soap: "솝",
    shampoo: "샴푸", perfume: "퍼퓸", candle: "캔들", bag: "백",
    wallet: "월렛", umbrella: "엄브렐러", ticket: "티켓", passport: "패스포트",
    luggage: "러기지", airport: "에어포트", flight: "플라이트", station: "스테이션",
    stop: "스톱", map: "맵", tour: "투어", trip: "트립",
    travel: "트래블", resort: "리조트", lobby: "로비", lounge: "라운지",
    terrace: "테라스", mart: "마트", store: "스토어", shop: "샵",
    market: "마켓", mall: "몰", bakery: "베이커리", library: "라이브러리",
    museum: "뮤지엄", gallery: "갤러리", cinema: "시네마", theater: "시어터",
    concert: "콘서트", festival: "페스티벌", school: "스쿨", class: "클래스",
    campus: "캠퍼스", club: "클럽", gym: "짐", hospital: "호스피탈",
    bank: "뱅크", post: "포스트", city: "시티", town: "타운",
    street: "스트리트", bridge: "브리지", tower: "타워", center: "센터",
    plaza: "플라자", building: "빌딩", elevator: "엘리베이터", escalator: "에스컬레이터",
    parking: "파킹", fashion: "패션", shirt: "셔츠", tshirt: "티셔츠",
    hoodie: "후디", jacket: "재킷", coat: "코트", sweater: "스웨터",
    cardigan: "카디건", jeans: "진스", pants: "팬츠", skirt: "스커트",
    dress: "드레스", suit: "수트", cap: "캡", hat: "햇",
    scarf: "스카프", glove: "글러브", shoes: "슈즈", sneaker: "스니커",
    sneakers: "스니커즈", boots: "부츠", socks: "삭스", watch: "워치",
    ring: "링", necklace: "네크리스", glasses: "글래시스", sunglasses: "선글라스",
    size: "사이즈", fit: "핏", price: "프라이스", sale: "세일",
    discount: "디스카운트", refund: "리펀드", order: "오더", cart: "카트",
    checkout: "체크아웃", receipt: "리시트", gift: "기프트", box: "박스",
    pack: "팩", package: "패키지", brand: "브랜드", limited: "리미티드",
    edition: "에디션", goods: "굿즈", review: "리뷰", rating: "레이팅",
    tip: "팁", tips: "팁스", guide: "가이드", schedule: "스케줄",
    plan: "플랜", meeting: "미팅", project: "프로젝트", report: "리포트",
    slide: "슬라이드", draft: "드래프트", check: "체크", checklist: "체크리스트",
    target: "타깃", goal: "골", rule: "룰", focus: "포커스",
    break: "브레이크", rest: "레스트", habit: "해빗", mission: "미션",
    task: "태스크", job: "잡", work: "워크", career: "커리어",
    business: "비즈니스", startup: "스타트업", marketing: "마케팅", budget: "버짓",
    cost: "코스트", profit: "프로핏", contract: "콘트랙트", patent: "패턴트",
    license: "라이선스", computer: "컴퓨터", laptop: "랩톱", desktop: "데스크톱",
    tablet: "태블릿", phone: "폰", smartphone: "스마트폰", battery: "배터리",
    charger: "차저", cable: "케이블", adapter: "어댑터", headset: "헤드셋",
    earphone: "이어폰", earphones: "이어폰", earbuds: "이어버즈", gamepad: "게임패드",
    controller: "컨트롤러", webcam: "웹캠", router: "라우터", printer: "프린터",
    scanner: "스캐너", internet: "인터넷", network: "네트워크", online: "온라인",
    offline: "오프라인", website: "웹사이트", domain: "도메인", hosting: "호스팅",
    deploy: "디플로이", release: "릴리스", build: "빌드", debug: "디버그",
    log: "로그", logs: "로그", alert: "얼럿", warning: "워닝",
    backup: "백업", restore: "리스토어", sync: "싱크", reset: "리셋",
    restart: "리스타트", reboot: "리부트", refresh: "리프레시", reload: "리로드",
    search: "서치", filter: "필터", sort: "소트", copy: "카피",
    paste: "페이스트", cut: "컷", undo: "언두", redo: "리두",
    save: "세이브", load: "로드", export: "익스포트", import: "임포트",
    print: "프린트", share: "셰어", send: "센드", delete: "딜리트",
    edit: "에딧", preview: "프리뷰", zoom: "줌", click: "클릭",
    scroll: "스크롤", swipe: "스와이프", drag: "드래그", drop: "드롭",
    hover: "호버", popup: "팝업", banner: "배너", modal: "모달",
    widget: "위젯", plugin: "플러그인", theme: "테마", icon: "아이콘",
    logo: "로고", font: "폰트", layout: "레이아웃", grid: "그리드",
    header: "헤더", footer: "푸터", sidebar: "사이드바", form: "폼",
    input: "인풋", output: "아웃풋", text: "텍스트", string: "스트링",
    number: "넘버", array: "어레이", object: "오브젝트", function: "펑션",
    module: "모듈", framework: "프레임워크", token: "토큰", prompt: "프롬프트",
    agent: "에이전트", chatbot: "챗봇", chatgpt: "챗지피티", gemini: "제미나이",
    claude: "클로드", openai: "오픈에이아이", embedding: "임베딩", vector: "벡터",
    index: "인덱스", query: "쿼리", database: "데이터베이스", schema: "스키마",
    queue: "큐", worker: "워커", thread: "스레드", async: "에이싱크",
    stream: "스트림", buffer: "버퍼", socket: "소켓", webhook: "웹훅",
    proxy: "프록시", security: "시큐리티", privacy: "프라이버시", password: "패스워드",
    account: "어카운트", admin: "어드민", access: "액세스", key: "키",
    hash: "해시", encrypt: "인크립트", readme: "리드미", markdown: "마크다운",
    docs: "독스", doc: "독", spec: "스펙", benchmark: "벤치마크",
    latency: "레이턴시", storage: "스토리지", disk: "디스크", drive: "드라이브",
    zip: "집", exe: "이엑스이", batch: "배치", terminal: "터미널",
    shell: "셸", console: "콘솔", command: "커맨드", option: "옵션",
    flag: "플래그", default: "디폴트", custom: "커스텀", auto: "오토",
    manual: "매뉴얼", mode: "모드", expert: "엑스퍼트", lite: "라이트",
    beta: "베타", alpha: "알파", patch: "패치", hotfix: "핫픽스",
    git: "깃", gitlab: "깃랩", notion: "노션", slack: "슬랙",
    figma: "피그마", canva: "캔바", blender: "블렌더", unity: "유니티",
    unreal: "언리얼", godot: "고도", steam: "스팀", tiktok: "틱톡",
    instagram: "인스타그램", twitter: "트위터", reddit: "레딧", spotify: "스포티파이",
    netflix: "넷플릭스", amazon: "아마존", microsoft: "마이크로소프트", nvidia: "엔비디아",
    intel: "인텔", amd: "에이엠디", samsung: "삼성", kakao: "카카오",
    naver: "네이버", gamer: "게이머", gaming: "게이밍", arcade: "아케이드",
    indie: "인디", action: "액션", puzzle: "퍼즐", horror: "호러",
    fantasy: "판타지", romance: "로맨스", comedy: "코미디", thriller: "스릴러",
    adventure: "어드벤처", survival: "서바이벌", sandbox: "샌드박스", party: "파티",
    guild: "길드", clan: "클랜", raid: "레이드", dungeon: "던전",
    field: "필드", match: "매치", battle: "배틀", fight: "파이트",
    attack: "어택", defense: "디펜스", guard: "가드", dodge: "닷지",
    jump: "점프", dash: "대시", combo: "콤보", critical: "크리티컬",
    damage: "데미지", heal: "힐", buff: "버프", debuff: "디버프",
    mana: "마나", stamina: "스태미나", shield: "실드", sword: "소드",
    bow: "보우", gun: "건", armor: "아머", potion: "포션",
    coin: "코인", gem: "젬", loot: "루트", gacha: "가챠",
    skin: "스킨", avatar: "아바타", fail: "페일", retry: "리트라이",
    win: "윈", lose: "루즈", draw: "드로우", replay: "리플레이",
    highlight: "하이라이트", clip: "클립", channel: "채널", subscribe: "서브스크라이브",
    follow: "팔로우", comment: "코멘트", feed: "피드", timeline: "타임라인",
    playlist: "플레이리스트", album: "앨범", track: "트랙", single: "싱글",
    remix: "리믹스", cover: "커버", live: "라이브", show: "쇼",
    encore: "앙코르", episode: "에피소드", trailer: "트레일러", teaser: "티저",
    spoiler: "스포일러", ending: "엔딩", opening: "오프닝", melody: "멜로디",
    rhythm: "리듬", beat: "비트", bass: "베이스", guitar: "기타",
    piano: "피아노", drum: "드럼", violin: "바이올린", vocal: "보컬",
    chorus: "코러스", solo: "솔로", duet: "듀엣", volume: "볼륨",
    mute: "뮤트", stereo: "스테레오", mono: "모노", echo: "에코",
    reverb: "리버브", noise: "노이즈", podcast: "팟캐스트", news: "뉴스",
    sport: "스포츠", sports: "스포츠", soccer: "사커", baseball: "베이스볼",
    basketball: "배스킷볼", tennis: "테니스", golf: "골프", swim: "스윔",
    yoga: "요가", pilates: "필라테스", running: "러닝", marathon: "마라톤",
    diet: "다이어트", fitness: "피트니스", health: "헬스", vitamin: "비타민",
    capsule: "캡슐", allergy: "알레르기", science: "사이언스", space: "스페이스",
    rocket: "로켓", planet: "플래닛", robot: "로봇", laser: "레이저",
    radar: "레이더", sensor: "센서", lens: "렌즈", shutter: "셔터",
    flash: "플래시", selfie: "셀피", portrait: "포트레이트", landscape: "랜드스케이프",
    frame: "프레임", canvas: "캔버스", sketch: "스케치", paint: "페인트",
    brush: "브러시", color: "컬러", design: "디자인", art: "아트",
    craft: "크래프트", paper: "페이퍼", sticker: "스티커", poster: "포스터",
    stamp: "스탬프", badge: "배지", trophy: "트로피", medal: "메달",
    crown: "크라운", ribbon: "리본", world: "월드", earth: "어스",
    nature: "네이처", culture: "컬처", history: "히스토리", language: "랭귀지",
    english: "잉글리시", korean: "코리안", japanese: "재패니즈", chinese: "차이니즈",
    french: "프렌치", quiz: "퀴즈", exam: "이그잼", study: "스터디",
    lesson: "레슨", course: "코스", lecture: "렉처", seminar: "세미나",
    fact: "팩트", idea: "아이디어", concept: "콘셉트", reason: "리즌",
    chance: "찬스", choice: "초이스", present: "프레젠트", past: "패스트",
    start: "스타트", end: "엔드", finish: "피니시", close: "클로즈",
    enter: "엔터", exit: "엑시트", back: "백", next: "넥스트",
    prev: "프리브", up: "업", down: "다운", top: "톱",
    bottom: "보텀", wait: "웨이트", hurry: "허리", goodbye: "굿바이",
    goodnight: "굿나잇", goodmorning: "굿모닝", thankyou: "땡큐", congratulation: "콩그래츄레이션",
    birthday: "버스데이", christmas: "크리스마스", halloween: "할로윈", picnic: "피크닉",
    date: "데이트", walk: "워크", sleep: "슬립", nap: "냅",
    wake: "웨이크", bath: "배스", cook: "쿡", wash: "워시",
    laundry: "론드리", iron: "아이언", read: "리드", write: "라이트",
    sing: "싱", dance: "댄스", play: "플레이", listen: "리슨",
    speak: "스피크", talk: "토크", call: "콜", message: "메시지",
    reply: "리플라이", confirm: "컨펌", cancel: "캔슬", agree: "어그리",
    pass: "패스", miracle: "미러클", legend: "레전드", champion: "챔피언",
    record: "레코드", trend: "트렌드", viral: "바이럴", meme: "밈",
    hashtag: "해시태그", status: "스테이터스", away: "어웨이", sample: "샘플",
    template: "템플릿", preset: "프리셋", slider: "슬라이더", toggle: "토글",
    switch: "스위치", tooltip: "툴팁", dropdown: "드롭다운", checkbox: "체크박스",
    clock: "클락", stopwatch: "스톱워치", traffic: "트래픽", stock: "스톡",
    crypto: "크립토", cash: "캐시", pay: "페이", reward: "리워드",
    mileage: "마일리지", membership: "멤버십", standard: "스탠더드", deluxe: "디럭스",
    diamond: "다이아몬드", platinum: "플래티넘", bronze: "브론즈", master: "마스터",
    grandmaster: "그랜드마스터", challenger: "챌린저", novice: "노비스", rookie: "루키",
    veteran: "베테랑", mythic: "미식", epic: "에픽", rare: "레어",
    common: "커먼", nightmare: "나이트메어", inferno: "인페르노", tutorial: "튜토리얼",
    campaign: "캠페인", scenario: "시나리오", chapter: "챕터", archive: "아카이브",
    inventory: "인벤토리", equip: "이큅", upgrade: "업그레이드", enhance: "인핸스",
    evolve: "이볼브", summon: "서먼", trade: "트레이드", ranking: "랭킹",
    ladder: "래더", tournament: "토너먼트", pause: "포즈", resume: "리줌",
    skip: "스킵", speedrun: "스피드런", achievement: "어치브먼트", title: "타이틀",
  };

  const LETTER_KO = {
    A: "에이", B: "비", C: "씨", D: "디", E: "이", F: "에프", G: "지",
    H: "에이치", I: "아이", J: "제이", K: "케이", L: "엘", M: "엠", N: "엔",
    O: "오", P: "피", Q: "큐", R: "알", S: "에스", T: "티", U: "유",
    V: "브이", W: "더블유", X: "엑스", Y: "와이", Z: "제트",
  };

  const SINO_DIGIT = ["영", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];
  const SINO_UNIT = ["", "십", "백", "천"];
  const SINO_GROUP = ["", "만", "억", "조"];
  const NATIVE_ONES = ["", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉"];
  const NATIVE_TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"];

  function readSino(numStr) {
    const clean = numStr.replace(/,/g, "");
    if (!/^\d+$/.test(clean)) return numStr;
    if (/^0+$/.test(clean)) return "영";
    const digits = clean.replace(/^0+/, "");
    if (digits.length > 16) return [...digits].map((d) => SINO_DIGIT[+d]).join("");
    const groups = [];
    for (let i = digits.length; i > 0; i -= 4) {
      groups.push(digits.slice(Math.max(0, i - 4), i));
    }
    const parts = [];
    for (let g = groups.length - 1; g >= 0; g--) {
      const grp = groups[g];
      let out = "";
      for (let i = 0; i < grp.length; i++) {
        const d = +grp[i];
        const pos = grp.length - 1 - i;
        if (d === 0) continue;
        if (d === 1 && pos > 0) out += SINO_UNIT[pos];
        else out += SINO_DIGIT[d] + SINO_UNIT[pos];
      }
      if (out) {
        if (g === 1 && grp === "1") out = "";
        parts.push(out + SINO_GROUP[g]);
      }
    }
    return parts.join(" ");
  }

  function readNative(n) {
    if (n <= 0 || n >= 100) return readSino(String(n));
    const t = Math.floor(n / 10);
    const o = n % 10;
    if (n === 20) return "스무";
    return NATIVE_TENS[t] + NATIVE_ONES[o];
  }

  function readDigits(str) {
    return [...str].map((ch) => (ch === "0" ? "공" : SINO_DIGIT[+ch])).join("");
  }

  function readEnglishToken(word) {
    const upper = word.toUpperCase();
    if (ACRONYMS[upper]) return ACRONYMS[upper];
    const lower = word.toLowerCase();
    if (LOANWORDS[lower]) return LOANWORDS[lower];
    // Handle simple English plurals cleanly (e.g. friends -> 프렌즈, apps -> 앱스, tests -> 테스트)
    if (lower.endsWith("s") && lower.length > 3 && LOANWORDS[lower.slice(0, -1)]) {
      const base = LOANWORDS[lower.slice(0, -1)];
      const last = base[base.length - 1];
      if ("스즈츠치쉬트크프".includes(last)) return base;
      const dec = decomposeSyllable(last);
      const jong = dec ? dec[2] : 0;
      const suffix = [1, 17, 19, 24, 25, 26].includes(jong) ? "스" : "즈";
      return base + suffix;
    }
    // Spell out short uppercase acronyms letter-by-letter
    if (word === upper && /^[A-Z]{2,5}$/.test(word)) {
      return [...word].map((c) => LETTER_KO[c] || c).join("");
    }
    // Fallback: spell letters clearly so zero <unk> occurs
    return [...upper].map((c) => LETTER_KO[c] || "").join("");
  }

  function normalizeNumbersAndEnglish(raw) {
    let s = String(raw || "")
      .replace(/[‘’‚‛`´]/g, "'")
      .replace(/[“”„‟«»]/g, '"')
      .replace(/[–—―]/g, ", ")
      // Parenthetical asides -> natural comma pauses: 로딩기(초기 대량 섭취) -> 로딩기, 초기 대량 섭취,
      .replace(/\s*\(\s*/g, ", ")
      .replace(/\s*\)\s*/g, ", ")
      // Numeric ranges with tilde: 3~4주 -> 3에서 4주 (before plain tilde -> space)
      .replace(/(\d[\d,]*(?:\.\d+)?)\s*[~〜]\s*(\d[\d,]*(?:\.\d+)?)/g, "$1에서 $2")
      .replace(/[~〜]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    // Phone numbers: 010-1234-5678
    s = s.replace(/\b(0\d{1,2})-(\d{3,4})-(\d{4})\b/g, (_, a, b, c) =>
      `${readDigits(a)} ${readDigits(b)} ${readDigits(c)}`
    );

    // Fractions: 1/4 -> 사 분의 일
    s = s.replace(/(\d+)\s*\/\s*(\d+)/g, (_, num, den) =>
      `${readSino(den)} 분의 ${readSino(num)}`
    );

    // Check clock time with optional Korean particle: "3:30에" -> "세 시 삼십 분에"
    s = s.replace(/(\d{1,2}):(\d{2})(?=\s|$|[.,!?가-힣])/g, (_, h, m) => {
      const hh = +h, mm = +m;
      if (mm >= 0 && mm < 60 && hh >= 0 && hh <= 24) {
        const hText = hh === 0 ? "영" : readNative(hh);
        return mm === 0 ? `${hText} 시` : `${hText} 시 ${readSino(String(mm))} 분`;
      }
      return `${readSino(h)} 대 ${readSino(m)}`;
    });

    // Months with irregular readings (6월 -> 유월, 10월 -> 시월)
    s = s.replace(/(\d{1,2})\s*월/g, (_, m) => {
      const mm = +m;
      if (mm === 6) return "유월";
      if (mm === 10) return "시월";
      return `${readSino(String(mm))}월`;
    });

    // Native counters: 시, 개, 명, 잔, 병, 권, 마리, 장, 살, 달, ... (allow Korean particles like 에/은/이/을/도!)
    s = s.replace(/(\d{1,2})\s*(시|개|명|잔|병|권|마리|장|살|달|곳|가지|그릇|조각|송이|자루|켤레|채|곡|편)/g, (full, num, unit) => {
      const n = +num;
      if (n >= 1 && n <= 99) return `${readNative(n)} ${unit}`;
      return `${readSino(num)} ${unit}`;
    });

    // Currency prefixes: ₩5,000 / $12.5 / €20 / ¥1,000 (MUST run before generic Decimals!)
    s = s.replace(/([₩$€¥])\s*(\d[\d,]*(?:\.\d+)?)/g, (_, sym, num) => {
      const unit = { "₩": "원", "$": "달러", "€": "유로", "¥": "엔" }[sym];
      const spoken = num.includes(".")
        ? num.split(".").map((part, idx) => idx === 0 ? readSino(part) : [...part].map((d) => SINO_DIGIT[+d]).join("")).join(" 점 ")
        : readSino(num);
      return `${spoken} ${unit}`;
    });

    // Temperature: 23℃ / 23.5°C / 23° (MUST run before generic Decimals!)
    s = s.replace(/(\d[\d,]*(?:\.\d+)?)\s*(?:℃|°C|°)/g, (_, num) => {
      const spoken = num.includes(".")
        ? num.split(".").map((part, idx) => idx === 0 ? readSino(part) : [...part].map((d) => SINO_DIGIT[+d]).join("")).join(" 점 ")
        : readSino(num);
      return `${spoken} 도`;
    });

    // Currency & common units attached to digits (supports decimals like 1.5L/2.5g & Korean particles like 의/에/만!)
    const unitMap = [
      ["원", " 원"], ["점", " 점"], ["분", " 분"], ["초", " 초"], ["일", "일"],
      ["년", " 년"], ["도", " 도"], ["층", " 층"], ["호", " 호"], ["배", " 배"],
      ["번", " 번"], ["회", " 회"], ["위", " 위"], ["등", " 등"], ["세", " 세"],
      ["MB", " 메가바이트"], ["GB", " 기가바이트"], ["KB", " 킬로바이트"], ["TB", " 테라바이트"],
      ["ms", " 밀리초"], ["Hz", " 헤르츠"], ["kHz", " 킬로헤르츠"], ["MHz", " 메가헤르츠"], ["GHz", " 기가헤르츠"], ["dB", " 데시벨"],
      ["cm", " 센티미터"], ["mm", " 밀리미터"], ["km", " 킬로미터"], ["ml", " 밀리리터"], ["mL", " 밀리리터"],
      ["kg", " 킬로그램"], ["mg", " 밀리그램"], ["kV", " 킬로볼트"], ["m", " 미터"], ["g", " 그램"], ["L", " 리터"],
    ];
    for (const [rawU, koU] of unitMap) {
      const escaped = rawU.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*${escaped}(?![a-zA-Z])`, "g");
      s = s.replace(re, (_, n) => {
        const spoken = n.includes(".")
          ? n.split(".").map((part, idx) => idx === 0 ? readSino(part) : [...part].map((d) => SINO_DIGIT[+d]).join("")).join(" 점 ")
          : readSino(n);
        return `${spoken}${koU}`;
      });
    }

    // Percent (supports decimals like 5.4% -> 오 점 사 퍼센트, MUST run before generic Decimals!)
    s = s.replace(/(\d[\d,]*(?:\.\d+)?)\s*%/g, (_, n) => {
      const spoken = n.includes(".")
        ? n.split(".").map((part, idx) => idx === 0 ? readSino(part) : [...part].map((d) => SINO_DIGIT[+d]).join("")).join(" 점 ")
        : readSino(n);
      return `${spoken} 퍼센트`;
    });

    // Decimals: 5.4 -> 오 점 사
    s = s.replace(/(\d[\d,]*)\.(\d+)/g, (_, a, b) =>
      `${readSino(a)} 점 ${[...b].map((d) => SINO_DIGIT[+d]).join("")}`
    );

    // Shopping promos: 1+1 -> 원 플러스 원, 2+1 -> 투 플러스 원
    s = s.replace(/(?<!\d)1\s*\+\s*1(?!\d)/g, "원 플러스 원");
    s = s.replace(/(?<!\d)2\s*\+\s*1(?!\d)/g, "투 플러스 원");

    // Math between digits: 3 + 5 -> 삼 더하기 오, 3 × 4 -> 삼 곱하기 사
    s = s.replace(/(\d[\d,]*)\s*\+\s*(\d[\d,]*)/g, (_, a, b) => `${readSino(a)} 더하기 ${readSino(b)}`);
    s = s.replace(/(\d[\d,]*)\s*×\s*(\d[\d,]*)/g, (_, a, b) => `${readSino(a)} 곱하기 ${readSino(b)}`);

    // Remaining symbols: phrase/suffix '+' -> 플러스, '&' -> 앤, '=' -> 는
    s = s.replace(/\+/g, " 플러스 ");
    s = s.replace(/&/g, " 앤 ");
    s = s.replace(/=/g, " 는 ");

    // Remaining English + mixed tokens (e.g. "ONNX", "INT8", "WebAssembly")
    s = s.replace(/[A-Za-z][A-Za-z0-9]*/g, (tok) => readEnglishToken(tok));

    // Remaining plain numbers & tidy punctuation from parenthetical pauses
    s = s.replace(/\d[\d,]*/g, (n) => readSino(n));
    s = s
      .replace(/,\s*(?=[.,!?]|$)/g, "")
      .replace(/([!?])\./g, "$1")
      .replace(/(?:,\s*){2,}/g, ", ")
      .replace(/^\s*,\s*/g, "")
      .replace(/\s+,/g, ",")
      .replace(/\s+/g, " ")
      .trim();

    // Standalone Korean chat jamo & abbreviations (run abbreviations BEFORE single jamo!)
    const chatMap = [
      ["ㄱㅅ", " 감사 "], ["ㅈㅅ", " 죄송 "], ["ㅊㅋ", " 추카 "], ["ㅎㅇ", " 하이 "],
      ["ㅂㅂ", " 바이바이 "], ["ㅃㅃ", " 바이바이 "], ["ㅇㅇ", " 응 "], ["ㄴㄴ", " 노노 "],
      ["ㅇㅈ", " 인정 "], ["ㄱㅊ", " 갠춘 "], ["ㅁㄹ", " 몰라 "], ["ㄱㄷ", " 기다려 "],
    ];
    for (const [abbr, spoken] of chatMap) {
      s = s.replaceAll(abbr, spoken);
    }
    s = s.replace(/ㄷ{2,}/g, " 덜덜 ");
    s = s.replace(/ㅋ{3,}/g, " 크크크 ");
    s = s.replace(/ㅋ{2}/g, " 크크 ");
    s = s.replace(/ㅋ/g, " 크 ");
    s = s.replace(/ㅎ{2,}/g, " 흐흐 ");
    s = s.replace(/ㅎ/g, " 흐 ");
    s = s.replace(/ㅠ{2,}/g, " 유유 ");
    s = s.replace(/ㅠ/g, " 유 ");
    s = s.replace(/ㅜ{2,}/g, " 우우 ");
    s = s.replace(/ㅜ/g, " 우 ");
    s = s
      .replace(/\s+([,.?!;:])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();

    // Common Korean word-level pronunciation overrides (compounds with ㄴ-insertion etc.)
    s = s.replace(/풀잎/g, "풀립");
    s = s.replace(/나뭇잎/g, "나문닙");
    s = s.replace(/깻잎/g, "깬닙");
    s = s.replace(/색연필/g, "생년필");
    s = s.replace(/한여름/g, "한녀름");
    s = s.replace(/맑고/g, "말꼬");
    s = s.replace(/읽고/g, "일꼬");
    s = s.replace(/맑게/g, "말께");
    s = s.replace(/읽게/g, "일께");

    // Strip any leftover unsupported symbols
    s = s.replace(/[^가-힣\s,.?!;:'"()—…]/g, " ");
    s = s.replace(/\s+/g, " ").trim();
    return s;
  }

  /**
   * Apply core Korean phonological rules (pure JS approximation of g2pk).
   * Handles: coda neutralization, double-coda, palatalization, ㅎ-deletion/aspiration,
   * nasalization, liquidization, liaison, and basic obstruent tensification.
   */
  const DOUBLE_JONG_FINAL = {
    3: 1,   // ㄳ -> ㄱ
    5: 4,   // ㄵ -> ㄴ
    6: 4,   // ㄶ -> ㄴ
    9: 1,   // ㄺ -> ㄱ
    10: 16, // ㄻ -> ㅁ
    11: 8,  // ㄼ -> ㄹ
    12: 8,  // ㄽ -> ㄹ
    13: 8,  // ㄾ -> ㄹ
    14: 17, // ㄿ -> ㅂ
    15: 8,  // ㅀ -> ㄹ
    18: 17, // ㅄ -> ㅂ
  };

  // Double-coda split when followed by a vowel (silent ㅇ cho=11): [keepJong, moveCho]
  const DOUBLE_JONG_SPLIT = {
    3: [1, 10],  // ㄳ -> ㄱ + ㅆ
    5: [4, 12],  // ㄵ -> ㄴ + ㅈ
    6: [4, 11],  // ㄶ -> ㄴ + (silent)
    9: [8, 0],   // ㄺ -> ㄹ + ㄱ
    10: [8, 6],  // ㄻ -> ㄹ + ㅁ
    11: [8, 7],  // ㄼ -> ㄹ + ㅂ
    12: [8, 10], // ㄽ -> ㄹ + ㅆ
    13: [8, 16], // ㄾ -> ㄹ + ㅌ
    14: [8, 17], // ㄿ -> ㄹ + ㅍ
    15: [8, 11], // ㅀ -> ㄹ + (silent)
    18: [17, 10],// ㅄ -> ㅂ + ㅆ
  };

  const JONG_TO_CHO = {
    1: 0, 2: 1, 4: 2, 7: 3, 8: 5, 16: 6, 17: 7, 19: 9, 20: 10,
    22: 12, 23: 14, 24: 15, 25: 16, 26: 17, 27: 18,
  };

  const JONG_NEUTRAL = {
    2: 1, 24: 1, // ㄲ, ㅋ -> ㄱ
    19: 7, 20: 7, 22: 7, 23: 7, 25: 7, 27: 7, // ㅅㅆㅈㅊㅌㅎ -> ㄷ
    26: 17, // ㅍ -> ㅂ
  };

  const ASPIRATE_MAP = { 0: 15, 3: 16, 7: 17, 12: 14 }; // ㄱ->ㅋ, ㄷ->ㅌ, ㅂ->ㅍ, ㅈ->ㅊ
  const TENSE_MAP = { 0: 1, 3: 4, 7: 8, 9: 10, 12: 13 };  // ㄱㄷㅂㅅㅈ -> ㄲㄸㅃㅆㅉ

  function applyKoreanPhonology(word) {
    const chars = [...word];
    const syls = chars.map((ch) => decomposeSyllable(ch));

    for (let i = 0; i < syls.length; i++) {
      const cur = syls[i];
      if (!cur) continue;
      const next = i + 1 < syls.length ? syls[i + 1] : null;

      if (next) {
        let [c1, v1, j1] = cur;
        let [c2, v2, j2] = next;

        // 1) Palatalization: ㄷ/ㅌ/ㄾ + 이/히 -> 지/치
        if ((j1 === 7 || j1 === 25 || j1 === 13) && c2 === 11 && (v2 === 20 || v2 === 6)) {
          next[0] = j1 === 7 ? 12 : 14;
          cur[2] = j1 === 13 ? 8 : 0;
          continue;
        }
        // 2) ㅎ aspiration & deletion (with liaison for ㄶ/ㅀ before vowel: 않아 -> 아나, 괜찮아 -> 괜차나!)
        if (j1 === 27 || j1 === 6 || j1 === 15) {
          if (c2 === 11) {
            if (j1 === 6) { cur[2] = 0; next[0] = 2; }      // ㄶ + ㅇ -> ㄴ moves over
            else if (j1 === 15) { cur[2] = 0; next[0] = 5; } // ㅀ + ㅇ -> ㄹ moves over
            else { cur[2] = 0; }
            continue;
          }
          if (c2 in ASPIRATE_MAP) {
            next[0] = ASPIRATE_MAP[c2];
            cur[2] = j1 === 6 ? 4 : j1 === 15 ? 8 : 0;
            continue;
          }
          if (c2 === 9) {
            next[0] = 10;
            cur[2] = j1 === 6 ? 4 : j1 === 15 ? 8 : 0;
            continue;
          }
        }
        if (c2 === 18) { // next starts with ㅎ
          const base = DOUBLE_JONG_FINAL[j1] ?? j1;
          if (base === 1 || base === 2 || base === 24) { cur[2] = 0; next[0] = 15; continue; }
          if (base === 7 || base === 19 || base === 20 || base === 22 || base === 23 || base === 25) { cur[2] = 0; next[0] = 16; continue; }
          if (base === 17 || base === 26) { cur[2] = 0; next[0] = 17; continue; }
        }
        // 3) Liaison before vowel (silent ㅇ)
        if (j1 !== 0 && j1 !== 21 && c2 === 11) {
          if (j1 in DOUBLE_JONG_SPLIT) {
            const [keepJ, moveC] = DOUBLE_JONG_SPLIT[j1];
            cur[2] = keepJ;
            next[0] = moveC;
            continue;
          }
          if (j1 in JONG_TO_CHO) {
            next[0] = JONG_TO_CHO[j1];
            cur[2] = 0;
            continue;
          }
        }
        // 4) Simplify double coda before consonant
        if (j1 in DOUBLE_JONG_FINAL) {
          j1 = cur[2] = DOUBLE_JONG_FINAL[j1];
        }
        // 5) Neutralize coda before consonant
        if (j1 in JONG_NEUTRAL) {
          j1 = cur[2] = JONG_NEUTRAL[j1];
        }
        // 6) Nasalization (ㄱ/ㄷ/ㅂ + ㄴ/ㅁ -> ㅇ/ㄴ/ㅁ + ㄴ/ㅁ)
        if (c2 === 2 || c2 === 6) {
          if (j1 === 1) { cur[2] = 21; continue; }
          if (j1 === 7) { cur[2] = 4; continue; }
          if (j1 === 17) { cur[2] = 16; continue; }
        }
        // 7) Liquidization (ㄴ + ㄹ -> ㄹ + ㄹ, ㄹ + ㄴ -> ㄹ + ㄹ)
        if (j1 === 4 && c2 === 5) { cur[2] = 8; continue; }
        if (j1 === 8 && c2 === 2) { next[0] = 5; continue; }
        // 8) Nasalization after ㅇ/ㅁ + ㄹ -> ㄴ
        if ((j1 === 16 || j1 === 21 || j1 === 1 || j1 === 17) && c2 === 5) {
          next[0] = 2;
          if (j1 === 1) cur[2] = 21;
          else if (j1 === 17) cur[2] = 16;
          continue;
        }
        // 9) Basic obstruent tensification (ㄱ/ㄷ/ㅂ + ㄱ/ㄷ/ㅂ/ㅅ/ㅈ)
        if ((j1 === 1 || j1 === 7 || j1 === 17) && c2 in TENSE_MAP) {
          next[0] = TENSE_MAP[c2];
          continue;
        }
      } else {
        // Word-final coda neutralization
        let j1 = cur[2];
        if (j1 in DOUBLE_JONG_FINAL) j1 = cur[2] = DOUBLE_JONG_FINAL[j1];
        if (j1 in JONG_NEUTRAL) cur[2] = JONG_NEUTRAL[j1];
      }
    }

    return syls
      .map((s, idx) => (s ? composeSyllable(s[0], s[1], s[2]) : chars[idx]))
      .join("");
  }

  /**
   * Convert arbitrary Korean (+ numbers + common English) text into:
   *  - spokenText: normalized + phonologized Hangul string
   *  - ids: Int32/number array of UNIFIED_VOCAB ids wrapped with <bos>/<eos>
   *  - stress: matching zeros array
   */
  function phonemize(rawText) {
    const normalized = normalizeNumbersAndEnglish(rawText);
    if (!normalized) {
      return { normalized: "", spokenText: "", ids: [SPECIAL_ID["<bos>"], SPECIAL_ID["<eos>"]], stress: [0, 0] };
    }

    // Apply phonology per whitespace-delimited word
    const tokens = normalized.match(/[가-힣]+|[,.?!;:'"()—…]/g) || [];
    const wordsWithGaps = normalized.split(/(\s+)/);
    const spokenParts = wordsWithGaps.map((part) => {
      if (/^\s+$/.test(part)) return " ";
      return part.replace(/[가-힣]+/g, (w) => applyKoreanPhonology(w));
    });
    const spokenText = spokenParts.join("").replace(/\s+/g, " ").trim();

    const ids = [SPECIAL_ID["<bos>"]];
    for (let i = 0; i < spokenText.length; i++) {
      const ch = spokenText[i];
      if (ch === " ") {
        if (ids[ids.length - 1] !== SPECIAL_ID["<sp>"]) ids.push(SPECIAL_ID["<sp>"]);
        continue;
      }
      if (ch in SPECIAL_ID) {
        ids.push(SPECIAL_ID[ch]);
        continue;
      }
      const nfd = ch.normalize("NFD");
      for (const jamo of nfd) {
        const cp = jamo.codePointAt(0);
        if (cp === 0x110b) continue; // drop silent initial ㅇ
        if (CHO_MAP.has(cp)) ids.push(CHO_MAP.get(cp));
        else if (JUNG_MAP.has(cp)) ids.push(JUNG_MAP.get(cp));
        else if (JONG_MAP.has(cp)) ids.push(JONG_MAP.get(cp));
      }
    }
    ids.push(SPECIAL_ID["<eos>"]);
    const stress = new Array(ids.length).fill(0);
    return { normalized, spokenText, ids, stress, tokenCount: ids.length };
  }

  /** Split long paragraphs cleanly at sentence punctuation so each utterance fits comfortably. */
  function splitSentences(text) {
    const cleaned = String(text || "").trim();
    if (!cleaned) return [];
    const parts = cleaned
      .replace(/([.?!])\s+/g, "$1\n")
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return parts.length ? parts : [cleaned];
  }

  const api = { normalizeNumbersAndEnglish, applyKoreanPhonology, phonemize, splitSentences };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    globalScope.PulipG2P = api;
  }
})(typeof window !== "undefined" ? window : globalThis);

# 모바일 웹 63K 스킬 프롬프트 폭증·매 턴 OPFS 재스캔·`contextWindow` 미전달 수정

## 1. 근본 원인
운영 실측(모바일 웹 `"direct"` 엔진, `gpt-6.1-terra`)에서 다음 세 가지 원인이 복합적으로 작용하여 매 턴 이전 대화 히스토리가 100% 절삭(`messages=2`)되고 약 63K 프리필 지연이 발생했습니다.

1. **OPFS 프로젝트 스킬 전체 본문 덤프 (`packages/shell/src/apps/ax-dashboard/ax-skills.ts`)**:
   - `buildWebSkillsPromptBlock()`이 OPFS `.agents/skills/*/SKILL.md`에서 발견된 모든 스킬(~80개, 총 ~291 KB ≈ 62,846토큰)의 전체 `body`를 시스템 프롬프트에 그대로 이어붙였습니다.
2. **매 턴 OPFS 스킬 재스캔 (`packages/shell/web-worker/adk-snapshot-fs.ts`, `packages/shell/web-worker/agent-worker.ts`)**:
   - `agent-worker.ts`의 `beforeChatRequest: refresh`가 매 턴마다 `readAdkSnapshot`을 호출하여 `.agents/skills/*/SKILL.md` 전체를 반복 열기/읽기했습니다.
3. **클라우드 프로바이더 `contextWindow` 미전달 (`packages/shell/src/lib/chat-service.ts`, `packages/shell/src/lib/types.ts`, `src/main/domain/chat.ts`)**:
   - `nextain` 게이트웨이 모델 요청 시 `provider.contextWindow`가 누락되어 하위 `budgeted-conversation`이 6,000토큰 기본 한도로 폴백했습니다.

## 2. 수정 내용 및 불변 계약
1. **스킬 프롬프트 경량화 및 4,000자 하드 상한 (`packages/shell/src/apps/ax-dashboard/ax-skills.ts`)**:
   - `WebProjectSkill`에 optional `source?: "bundled" | "opfs"` 및 `path?: string` 메타데이터 추가(기존 호출자 100% 하위 호환).
   - 번들 핵심 스킬(`BUNDLED_AX_SKILLS`, 예: `hangul-documents`)은 우선 보존합니다.
   - OPFS 프로젝트 스킬은 전체 `body`를 시스템 프롬프트에 절대 포함하지 않고, `- <name> (<path>): <1줄 요약(최대 140자)>` 카탈로그 인덱스와 `"필요한 스킬이 있으면 read_file로 해당 SKILL.md를 필요 시점에 읽어 따르세요."` 안내만 렌더링합니다.
   - `buildWebSkillsPromptBlock()` 전체 출력에 **`MAX_WEB_SKILLS_PROMPT_CHARS = 4_000`자 하드 상한**을 적용하고, 초과 시 생략된 스킬 개수 요약(`... 외 N개 스킬 생략`)으로 마무리합니다.
2. **OPFS 스킬 목록 TTL 캐시 (`packages/shell/web-worker/adk-snapshot-fs.ts`, `packages/shell/web-worker/agent-worker.ts`)**:
   - `readAdkSnapshot()`에 `DEFAULT_SKILLS_CACHE_TTL_MS = 30_000`ms TTL 스킬 캐시와 `createAdkSkillsCache()`를 도입했습니다.
   - `config.json`, `AGENTS.md`, `rules`, `projects`는 매 턴 최신 상태를 유지하면서 `.agents/skills/*/SKILL.md` 재스캔 I/O만 캐시 재사용합니다.
3. **`nextain` 프로바이더 `contextWindow` 기본값 전달 (`packages/shell/src/lib/chat-service.ts`, `packages/shell/src/lib/types.ts`, `src/main/domain/chat.ts`)**:
   - `ProviderConfig` / `ProviderSelect`에 optional `contextWindow?: number`를 추가했습니다.
   - `sendChatMessage()`에서 `provider.provider === "nextain"`이고 `contextWindow`가 미지정이면 `DEFAULT_NEXTAIN_CONTEXT_WINDOW = 128_000`을 부여하며, 호출자가 명시한 값이나 타 프로바이더(`webllm` 등) 설정은 존중합니다.

## 3. 영구 회귀 테스트 목록
- `packages/shell/src/apps/ax-dashboard/__tests__/ax-skills.test.ts`
  - 80개 대형 OPFS `SKILL.md`(총 ~300 KB) 입력 시 `buildWebSkillsPromptBlock()` 결과 `<= 4,000`자 보장, 번들 `hangul-documents` 보존, OPFS 원문 `body` 미포함 및 `read_file`/`SKILL.md` 카탈로그 포함 검증.
  - 다중 행 장문 OPFS 스킬 설명의 1줄 최대 140자 절삭 검증.
- `packages/shell/web-worker/__tests__/adk-snapshot-fs.test.ts`
  - 80개 대형 OPFS 스킬 환경에서 `readAdkSnapshot` 연속 호출 시 TTL 내 OPFS 스킬 파일 재열기 0회(`config.json`은 즉시 반영), TTL 만료 후 재스캔, `buildWebSystemPromptFromSnapshot` 상한 준수 검증.
- `packages/shell/src/lib/__tests__/chat-service-context-window.test.ts`
  - `nextain` 클라우드 모델(`gpt-6.1-terra`, `gpt-6-luna`)의 `chat_request`에 `provider.contextWindow >= 64_000` 전달(new-core 및 legacy 경로), 명시값 보존, 비-`nextain`(`webllm`) 미주입 검증.

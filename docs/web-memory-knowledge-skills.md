# 일반 웹 모드 기억·지식 스킬 7종 계약 (OPFS 백엔드)

일반 웹 모드(`!isKioskDemo()`)의 웹 에이전트 워커(`packages/shell/web-worker/agent-worker.ts`)에서 OPFS(Origin Private File System) 백엔드로 개방하는 기억·지식 스킬 7종의 인터페이스, 저장 경로, 격리 및 폴백 계약입니다.

> 키오스크 데모 모드(`isKioskDemo()`)는 기존 읽기 전용 지식 도구(`makeKioskKnowledgeTools`)를 유지하며 본 쓰기 경로를 연결하지 않습니다.

## 1. 개방 스킬 7종 (`packages/shell/web-worker/web-memory-knowledge-tools.ts`)

| 분류 | 스킬 이름 | 역할 | 비고 |
| --- | --- | --- | --- |
| 기억 | `skill_memory_save` | OPFS 장기기억 저장 (`{ text, namespace?, tags? }`) | 빈 텍스트 거부, `writeChain` 직렬 저장 |
| 기억 | `skill_memory_recall` | OPFS 장기기억 검색 (`{ query, namespace?, limit? }`) | 한·영 토큰/부분 일치 + 최신순 정렬, 기본 `limit=5` |
| 지식 | `skill_knowledge_search` | 통합 지식 검색 (`{ query, k? }`) | `@naia-agent/adapters/knowledge-skill.js` 호환 |
| 지식 | `skill_knowledge_ask` | 근거 기반 질의응답 (`{ query }`) | 근거 부재 시 `abstained: true` 기권 |
| 지식 | `skill_knowledge_scope` | 지식 소스 및 카드 수 조회 (`{}`) | `scope: "web-opfs"`, 소스별 카드 수 집계 |
| 지식 | `skill_knowledge_graph` | 지식 그래프 노드·엣지·군집 조회 (`{}`) | 문서 노드 및 공유 소스/토큰 엣지 |
| 지식 | `skill_knowledge_store` | 웹 지식 항목 저장 (`{ content, title?, sourcePath? }`) | 저장 즉시 후속 `search`/`ask`/`scope`/`graph` 반영 |

- `packages/shell/web-worker/web-app-tools.ts`의 `WEB_NOT_YET_TOOL_NAMES`에서 위 7종을 제거합니다.
- 로컬 OS 프로세스가 필요한 `skill_browser_*`, `skill_tab_screenshot`, `skill_workspace_*`, `delegate_agent`는 계속 `WEB_NOT_YET_TOOL_NAMES`에 유지됩니다.

## 2. OPFS 저장 경로 및 스키마

- **기억 저장소**: `.naia/web-memory.json`
  - 형식: `{ "version": 1, "records": [{ "id", "namespace", "text", "tags", "updatedAt" }] }`
  - 기본 네임스페이스: `"personal"`
- **지식 저장소**: `.naia/web-knowledge-store.json`
  - 형식: `{ "version": 1, "entries": [{ "id", "title", "content", "sourcePath", "sourceUri", "updatedAt" }] }`
  - 검색·질의·스코프·그래프 시 기존 OPFS `naia-adk/knowledge/*.md`(및 루트 `knowledge/*.md`) 문서와 통합 집계합니다.

## 3. 네임스페이스 격리 및 오류 폴백

- **네임스페이스 격리**: `skill_memory_recall`은 요청된 `namespace`(생략 시 `"personal"`)와 정확히 일치하는 레코드만 검색·반환합니다. 타 네임스페이스(예: `"work"`)의 레코드가 교차 유출되지 않습니다.
- **손상/부재 JSON 폴백**: `.naia/web-memory.json` 또는 `.naia/web-knowledge-store.json` 파일이 없거나 JSON 파싱에 실패해도 예외를 전파하지 않고 빈 결과(`hits: []`, `totalCards: 0`, `nodes: []`, `abstained: true`)를 반환합니다.
- **직렬 쓰기 (`writeChain`)**: 동시 저장 요청은 내부 프로미스 체인으로 직렬화하며, OPFS 쓰기 오류는 best-effort로 처리해 워커를 중단시키지 않습니다.

## 4. 워커 합성 (`agent-worker.ts`)

- `withWebMemoryKnowledgeTools(base, { getRoot })`는 `makeCompositeToolExecutor`로 7종 도구를 `specs()`에 노출하고, 7종 외 도구 호출은 `base.execute`로 위임합니다.
- 일반 웹 모드(`!isKioskDemo()`)에서 `baseToolExecutor`에 `withWebMemoryKnowledgeTools`를 결합하고 `localToolNames`에 7종을 포함합니다.

## 5. 회귀 테스트 목록

- `packages/shell/web-worker/__tests__/web-memory-knowledge-tools.test.ts`
  1. 7종 스킬 `specs()` 노출 및 `WEB_NOT_YET_TOOL_NAMES` 미포함, 로컬 OS 도구 차단 유지 확인
  2. `skill_memory_save` → `skill_memory_recall` 한·영 검색 왕복, 네임스페이스(`"personal"` vs `"work"`) 격리, 새 인스턴스 재시작 복원 확인
  3. `skill_knowledge_store` → `skill_knowledge_search` / `skill_knowledge_ask` / `skill_knowledge_scope` / `skill_knowledge_graph` 통합 동작(OPFS `naia-adk/knowledge/*.md` + `.naia/web-knowledge-store.json`) 확인
  4. OPFS 부재·손상 JSON 시 예외 미전파 및 빈 결과 폴백 확인
- `packages/shell/web-worker/__tests__/web-app-tools.test.ts`
  - `WEB_NOT_YET_TOOL_NAMES` 차단 유지 확인(`skill_workspace_terminal_exec`, `skill_browser_navigate`)

---
name: hangul-documents
description: 나이아 웹 작업공간에 올린 한글 HWP·HWPX 공문이나 양식에서 본문과 표를 읽거나, 검토한 Markdown을 HWPX 사본으로 만들어 다시 확인할 때 사용한다.
tools:
  - skill_ax_doc_list
  - skill_ax_hwp_read
  - skill_ax_doc_read
  - skill_ax_doc_write
  - skill_ax_hwpx_fill
---

작업공간 목록은 `skill_ax_doc_list`로 확인하고, 사용자가 선택한 파일의 이름·확장자·폴더(`work/docs/` 또는 `work/vibe/`)를 식별한다. 같은 이름의 후보가 여러 개면 폴더까지 구분한다.

한글 공문(`.hwp`, `.hwp5`, `.hwpx`)을 읽을 때는 등록된 `skill_ax_hwp_read` 도구에 원본 경로(`path`)를 전달한다. 반환된 본문(`paragraphs`), 표(`tables`), Markdown(`markdown`)을 함께 확인한다. 예산표는 항목, 수량, 단가, 금액, 합계가 어느 행과 열에 속하는지 함께 읽는다. 미리보기 텍스트에 없는 붙임이나 병합 셀이 있으면 해당 위치를 알려 주고 원문에서 확인한 값만 인용한다.

초안 수정은 원본을 덮어쓰지 않고 `skill_ax_doc_write`로 별도 Markdown 파일(`.md`)에 저장한다. HWPX 출력 요청을 받으면 `skill_ax_doc_read`로 사용자가 확정한 Markdown을 OPFS에서 다시 읽고, 지정된 제출 양식(`templatePath`)과 별도 출력 경로(`outputPath`, `.hwpx`)를 확인한다. `skill_ax_hwpx_fill`로 별도 HWPX 사본을 만든 뒤, 생성된 사본을 `skill_ax_hwp_read`로 다시 열어 바뀐 예산 항목·행·열·합계·마감과 표 배치를 대조한다. 원본 HWP와 제출 양식 HWPX는 그대로 보존한다.

현 실행 환경에 `skill_ax_hwp_read`나 `skill_ax_hwpx_fill`이 없거나, 암호화·배포용·손상된 HWP5 또는 양식 불일치(`ax_hwp_unsupported`) 등으로 처리할 수 없으면 가능한 단계까지만 수행하고 남은 단계·파일명·미지원 사유를 안내한다. 일반 텍스트 읽기 도구(`read_file`)로 바이너리를 UTF-8로 해석하거나 파일 확장자만 바꿔 HWPX를 만들지 않는다. 다운로드 가능한 HWPX가 생성됐으나 웹 열람이 어려울 때는 노트북 한글에서 열 수 있도록 해당 파일명을 안내한다.

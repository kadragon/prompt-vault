# 기여 안내

Contributions and bug reports are welcome in English or Korean. Use invented examples only. Never include real conversations, account details or raw page dumps in issues or pull requests.

## 개발 환경과 검사

Node.js 24와 npm을 준비하고 저장소 루트에서 [CI](.github/workflows/ci.yml)와 같은 순서로 실행하세요.

```sh
npm ci
npm run check:versions
npm run lint
npm run typecheck
npm test
npm run build
```

[설치 안내](README.md#소스에서-설치하기)에 따라 Chrome에 `dist/`를 불러오세요. PR에는 무엇을 바꿨고 어떻게 확인했는지 적어 주세요.

## 사이트가 바뀐 뒤 내보내기가 안 될 때

새 대화에서 “과일 이름 세 개를 표로 정리해 줘”처럼 공개해도 좋은 문장으로 문제를 재현해 보세요. 이슈에는 다음 내용을 적어 주세요.

- 사이트 이름, Chrome 버전, Prompt Vault 버전
- 화면에서 달라진 부분과 문제를 재현하는 순서, 내보내기 방식(단일·일괄)과 파일 형식
- 기대한 결과와 실제 결과(예를 들어 표의 마지막 행이 빠짐)

**이슈와 PR에 실제 대화, 계정 정보, 페이지 원본 덤프를 절대 올리지 마세요.** 첨부 파일과 테스트 자료에도 같은 원칙을 적용하세요. 대화 주소나 화면 캡처 대신 가상의 예시로 설명하고 테스트에 HTML이 필요하면 문제를 일으키는 구조만 직접 작성하세요.

# Prompt Vault

Prompt Vault is an unofficial Chrome extension that saves ChatGPT, Claude and Gemini conversations locally as Markdown, PDF, JSON or HTML. It is not affiliated with OpenAI, Anthropic or Google.

ChatGPT, Claude, Gemini에서 나눈 대화를 내 컴퓨터에 보관할 수 있는 Chrome 확장 프로그램입니다. 브라우저 안에서 파일을 만들고 대화 내용을 외부 서버로 보내지 않습니다. OpenAI, Anthropic, Google과 제휴 관계가 없는 비공식 프로젝트입니다.

- **대화 하나 저장하기** — 대화창 상단에서 Markdown, PDF, JSON, HTML 중 원하는 형식을 누릅니다.
- **여러 대화 저장하기** — 일괄 내보내기 창에서 사이드바의 대화를 고릅니다. ChatGPT와 Claude의 프로젝트, Gemini 노트북, Claude 전체 기록에서도 고를 수 있습니다. 여러 대화를 JSON 파일 하나로 묶을 수도 있습니다.

웹페이지에서 대화를 읽기 때문에 사이트 화면 구성이 바뀌면 내보내기가 실패할 수 있습니다. 일괄 내보내기 중에는 현재 탭에서 대화를 차례로 여니 작업이 끝날 때까지 탭을 열어 두세요.

## 개인정보와 저장 위치

확장 프로그램은 세 사이트에서 대화 목록과 본문을 읽습니다. 일괄 내보내기 중에 대화를 열거나 이전 메시지로 스크롤하면 사이트가 서버에서 내용을 불러올 수 있습니다.

버튼 표시 설정은 Chrome 동기화를 켜면 다른 기기에도 적용됩니다. 도구 모음 고정 안내를 닫았는지는 이 기기에만 저장합니다. 대화 내용은 이 설정에 포함되지 않습니다. 내보낸 파일은 확장 프로그램을 삭제해도 남습니다. 공유하기 전에 개인정보가 남아 있는지 확인하세요. [개인정보 처리 안내](docs/PRIVACY.md)

## 소스에서 설치하기

Chrome과 Node.js 24(CI 기준), npm을 준비합니다. 이 저장소를 내려받아 압축을 풀거나 Git으로 복제한 뒤 저장소 루트에서 실행합니다.

```sh
npm ci
npm run build
```

1. Chrome에서 `chrome://extensions`를 열고 개발자 모드를 켭니다.
2. 압축을 푼 확장 프로그램을 로드하는 버튼을 눌러 `dist/` 폴더를 선택합니다.
3. 채팅 사이트를 열거나 이미 열어 둔 탭을 새로고침합니다. Chrome 도구 모음에서 Prompt Vault 아이콘을 누르면 대화창에 표시할 버튼을 고를 수 있습니다.

## 개발과 배포

오류 신고 방법과 CI 검사 순서는 [기여 안내](CONTRIBUTING.md)를 참고하세요.

사이트별로 대화를 읽는 코드는 [src/adapters/](src/adapters/)에, 화면과 저장 흐름은 [src/content/](src/content/)에, 파일 형식별 변환 코드는 [src/export/](src/export/)에 있습니다.

```sh
npm run lint
npm run typecheck
npm test
```

로컬에서는 별도 환경 변수나 API 키가 필요 없습니다. 버전을 올려 `main`에 병합하면 [GitHub Actions](.github/workflows/release.yml)가 기본 제공 비밀값 `GITHUB_TOKEN`을 `GH_TOKEN`으로 설정해 GitHub Release에 ZIP 파일을 올립니다. Chrome 웹 스토어에는 직접 등록합니다. [빌드·배포 절차](docs/runbook.md)와 [스토어 등록 안내](docs/store-listing.md)를 참고하세요.

## 라이선스

Prompt Vault 소스 코드는 [MIT 라이선스](LICENSE)로 배포합니다. 함께 배포하는 [외부 코드와 데이터](public/NOTICES.txt), [Jetendard](public/fonts/OFL.txt), [PromptVaultCJK](public/fonts/OFL-NotoSansCJK.txt)에는 각각의 라이선스가 적용됩니다.

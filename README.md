# AI 비서실 웹 (ai-office-web)

피클AI × 메타 뮤즈 **4·6·8턴 자동 회의** 대시보드. `ai-office-relay` 하나만 있으면 됩니다.
GitHub Pages 로 그대로 열립니다 (**비밀값 0**).

- 운영 주소: https://dp1776.github.io/ai-office-web/
- 화면 미리보기(샘플): https://dp1776.github.io/ai-office-web/preview.html

## 설정 (딱 2개, 공개값)

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "<Google OAuth 웹 클라이언트 ID>",
  RELAY_BASE_URL: "https://<render-주소>",
};
```

- `RELAY_SHARED_KEY` 같은 진짜 비밀값은 **절대 이 저장소에 넣지 않습니다.**
- Google Cloud 콘솔 → OAuth 클라이언트 → **승인된 JavaScript 원본**에
  `https://dp1776.github.io` 를 넣어야 로그인 버튼이 동작합니다.
- Render 쪽 `ALLOWED_ORIGINS` 에도 `https://dp1776.github.io` 를 넣습니다.

## 화면

### 로그인 게이트
- Google 로그인 성공 → `/api/auth/google` 로 ID 토큰 검증 → 24시간 세션 토큰
- 세션 토큰은 `sessionStorage` 에만 저장(탭을 닫으면 사라짐)
- 401(만료·권한 없음) → 로그아웃 화면으로 되돌림

### 탭 1 · 비서실 지시
- 대상 선택(피클AI / 메타 뮤즈) → **1회 질문**
- 25초 폴링으로 답변 확인, 화면에 띄우는 즉시 `ack`
- 피클AI = `source=pickle`, 메타 뮤즈 = `source=web`

### 탭 2 · 에이전트 채팅방
- 28초마다 `/api/agent-chat/feed` 동기화, 말풍선 대화
- 3인 구분
  - 나 : 오른쪽, 노랑 `#FEE500`
  - 피클AI : 왼쪽, 민트
  - 메타 뮤즈 : 왼쪽, 연보라
  - 아바타 · 이름표 · 말풍선 분리
- 1턴은 머리말(`[자동 회의 n/m]`)을 떼고 주제 원문만 표시
- 2턴 이후 중계문은 가운데 한 줄 배지 `🤝 회의 n/m · ○○에게 전달 중` 으로 접기
- 입력창 위 토글 `💬 1회 질문` / `🤝 자동 회의` (4턴 · 6턴 · 8턴, 기본 4턴, `sessionStorage` 저장)
- 메시지마다 `n/N` 배지, 상태줄 "다음 답변을 기다려요"
- **정리 · 되돌리기**는 화면에서만 (서버 기록은 그대로)

## 390px 모바일

`styles.css` 는 모바일 우선(390px)이고, 데스크톱에서는 가운데 520px 로 고정됩니다.

## Pages 배포

`main` 브랜치 루트를 그대로 올리면 됩니다. 저장소 Settings → Pages → Branch: `main` / `/ (root)`.
`.nojekyll` 이 있으므로 Jekyll 처리를 건너뜁니다.

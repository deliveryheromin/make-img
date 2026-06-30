# Image → SVG Evaluator-Optimizer Loop

타겟 raster 이미지를 입력하면, LLM 이 SVG 벡터 아트로 재현 → 서버에서 래스터화 → 유사도 채점 → 피드백 → 재생성을 반복하여 점수가 목표에 도달할 때까지 **스스로 수렴**하는 웹 데모.

Anthropic "Building Effective Agents" 의 **evaluator-optimizer** 패턴 구현체이며, **best-so-far hill climbing** 으로 best 점수의 단조 개선을 보장한다.

---

## 핵심 개념

- **항상 best-so-far(base) 에서 개선한다.** 다음 반복의 입력은 "직전 결과"가 아니라 "지금까지 점수가 가장 높은 후보"의 SVG·렌더·피드백이다.
- **퇴보 후보는 폐기(reject-worse)** 하되, 차트/로그에는 정직하게 기록한다. base 는 더 높은 점수가 나올 때만 교체된다.
- **이중 메트릭**: perceptual(LLM 비전 채점, 출렁임)과 pixel(기계적 MAD 유사도). 차트에는 둘과 함께 **monotonic best** 라인·목표선이 그려진다.
- **삼중+ 종료 조건**: 목표 점수 / plateau(연속 미개선) / 최대 반복 / 시간 초과 / 중단(abort).
- **Generator 와 Evaluator 모델 분리** — 평가자가 생성자의 맹점을 덜 물려받게 한다(본 데모 기본: Generator=Flash, Evaluator=Pro).

---

## 빠른 시작

### 1. 환경변수 설정

```bash
cp .env.example .env.local
```

`.env.local` 을 열어 최소한 다음을 채운다:

```dotenv
GEMINI_API_KEY=<실제 키>
GEMINI_GENERATOR_MODEL=gemini-3.5-flash   # 실제 사용 가능한 모델명으로 교체
GEMINI_EVALUATOR_MODEL=gemini-3.5-pro     # 실제 사용 가능한 모델명으로 교체
```

> API 키는 **서버에서만** 읽으며 클라이언트 번들·네트워크 응답에 절대 포함되지 않는다(`lib/config.ts` 가 `server-only`).

### 2. 설치 & 실행

```bash
pnpm install
pnpm dev          # http://localhost:3000
```

이미지를 업로드(PNG·JPG·WebP, ≤8MB)하고 목표 점수·최대 반복을 정한 뒤 **시작**.

---

## 환경변수

| 변수 | 필수 | 기본 | 설명 |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | ✅ | — | Gemini API 키(서버 전용) |
| `GEMINI_GENERATOR_MODEL` | ✅ | — | SVG 생성 모델(vision-capable) |
| `GEMINI_EVALUATOR_MODEL` | ✅ | — | 채점 모델(vision-capable) |
| `DEFAULT_TARGET_SCORE` | | 88 | UI 미지정 시 목표 점수 |
| `DEFAULT_MAX_ITERATIONS` | | 8 | UI 미지정 시 최대 반복 |
| `MAX_ITERATIONS_HARD_CAP` | | 20 | 서버 강제 상한(비용 폭주 방지) |
| `PLATEAU_PATIENCE` | | 3 | 연속 미개선 N회면 종료 |
| `LOOP_MAX_DURATION_MS` | | 240000 | 루프 전체 시간 상한 |
| `RENDER_SIZE` | | 320 | SVG/이미지 정규화 정사각 크기 |
| `PIXEL_COMPARE_SIZE` | | 96 | pixel 메트릭 계산 해상도 |
| `GEMINI_MAX_RETRIES` | | 3 | 429/5xx 백오프 재시도 |
| `GEMINI_TIMEOUT_MS` | | 60000 | LLM 호출당 타임아웃 |
| `MAX_UPLOAD_BYTES` | | 8388608 | 업로드 최대 용량(8MB) |

목표 점수·최대 반복은 UI 에서 override 가능하며, 위 DEFAULT 가 fallback 이다. 최대 반복은 `MAX_ITERATIONS_HARD_CAP` 로 clamp 된다.

---

## 아키텍처

```
app/
  page.tsx                  단일 페이지 UI
  api/loop/route.ts         POST: 이미지+params → SSE 스트림 (Node runtime)
lib/
  config.ts                 env 로드/검증 (서버 비밀의 유일한 진입점, server-only)
  gemini/
    client.ts               GoogleGenAI 초기화 + per-call 타임아웃 + 백오프 재시도
    generator.ts            generateSvg() — 보존 우선 SVG 생성
    evaluator.ts            evaluate() — structured output 강제 채점 + 파싱 폴백
  render/
    rasterize.ts            svgToPng (resvg, width/height 주입)
    normalize.ts            normalizeToSquare (sharp, 흰 배경 flatten)
  metric/pixel.ts           pixelSimilarity (sharp raw RGB MAD → 0–100)
  loop/
    orchestrator.ts         runLoop() — 순수 로직, I/O 는 콜백/주입
    types.ts                LoopEvent, LoopConfig, GeminiPort, RenderPort …
  util/svg.ts               extractSvg, ensureSvgSize
  util/sse.ts               SSE 인코딩
  client/stream.ts          브라우저 fetch streaming + SSE 파서
store/runStore.ts           zustand: 현재 실행 상태(휘발성)
components/                 Controls, Stage, Metric, ConvergenceChart, FeedbackLog
```

### 데이터 흐름 (SSE)

1. 클라이언트가 이미지(base64)+`{targetScore, maxIterations}` 를 `POST /api/loop` 로 전송.
2. 라우트는 즉시 `text/event-stream` 을 반환하고 서버에서 `runLoop` 를 실행하며 이벤트를 push.
3. 클라이언트는 `fetch` 의 `response.body` 리더로 스트림을 읽어 store 를 갱신(POST+fetch streaming).
4. **중단**: 클라이언트가 `AbortController` 로 fetch 를 취소 → 라우트가 `request.signal` 로 루프를 종료(진행 중 스텝 종료 후 1스텝 내 정지).

이벤트 타입: `start · phase · candidate · evaluated · best · skip · done · error` (스키마는 `lib/loop/types.ts`).

---

## 테스트

```bash
pnpm test        # orchestrator 단위 테스트(node:test + tsx)
pnpm typecheck   # tsc --noEmit
pnpm build       # 프로덕션 빌드(네이티브 모듈/번들 검증)
```

`tests/orchestrator.test.ts` 가 핵심 불변식을 검증한다:

- **best 점수 단조 비감소**(과거 하락 버그 회귀 방지) + reject-worse
- 목표 점수 / plateau / 시간 초과 / abort 종료 사유
- evaluator null → 1회 재시도 후 점수 캐리, SVG 추출 실패 시 skip

---

## 배포 노트

- 기본 타깃은 **로컬 개발**. `pnpm dev` 또는 `pnpm build && pnpm start`.
- **Vercel** 등 serverless 에 올릴 경우 함수 `maxDuration` 제한에 주의(반복이 많으면 스트림이 끊길 수 있음). `app/api/loop/route.ts` 에 `maxDuration = 300` 을 두었으나 플랜별 상한을 확인할 것. 장시간 무인 실행이 핵심이면 시간 제한 없는 자체 Node 서버/컨테이너를 권장.
- 네이티브 모듈(`@resvg/resvg-js`, `sharp`)은 `next.config.ts` 의 `serverExternalPackages` 로 처리. 배포 환경에서 prebuilt 바이너리 동작을 검증할 것.

---

## 기술 스택

Next.js 15 (App Router) · TypeScript · `@google/genai` · `@resvg/resvg-js` · `sharp` · `zod` · `zustand` · `recharts`

# CLAUDE.md — Image→SVG Evaluator-Optimizer Loop (서버 주도)

이 문서는 본 프로젝트의 **단일 진실 소스(living spec)** 이며, **구현과 항상 동기화**된다.
초기 설계 spec으로 출발했고 현재는 **구현 완료** 상태다. 동작·결정·튜닝이 바뀌면 이 문서를 같은 작업 안에서 갱신한다(규칙은 §0).

> 신규/모호한 결정이 필요하면 추측하지 말고 사용자에게 확인한다(원칙은 §10). 이미 확정된 결정도 §10에 정리돼 있다.

---

## 0. 문서 유지보수 규칙 (Keep This Doc In Sync) — 최우선

이 문서는 코드와 **함께** 갱신되는 living spec이다. 별도 작업으로 미루지 않는다.

**Claude Code 작업 규칙:** 본 프로젝트(`make-img`)에서 코드/동작/설계를 변경했다면, 응답을 마치기 전에 이 문서의 갱신 필요 여부를 **반드시 점검**하고 필요한 부분을 즉시 수정한다.

무엇을 어디에 갱신하나:
- **기능·동작 변경** → 해당 섹션(§1~§9) 본문 수정.
- **튜닝값/모델/파라미터 변경**(temperature, thinkingBudget, maxOutputTokens, 타임아웃, 종료 조건 등) → §5(환경 변수)·§9(Gemini 호출 명세) 갱신.
- **파일 추가/이동/삭제** → §6(디렉토리 구조) 갱신.
- **새 환경변수** → §5 + `.env.example` 동시 갱신.

작업 체크리스트: `코드 변경 → 관련 섹션 갱신 → typecheck/test 통과 확인`.

---

## 1. 프로젝트 개요

타겟 raster 이미지를 입력하면, LLM이 SVG 벡터 아트로 재현 → 렌더링 → 유사도 채점 → 피드백 → 재생성을 반복하여 점수가 목표에 도달할 때까지 **스스로 수렴**하는 웹 서비스. evaluator-optimizer 패턴(Anthropic "Building Effective Agents")의 구현체이며, **best-so-far hill climbing**으로 단조 개선을 보장한다.

핵심 차별점: 종료 조건이 단순 pass/fail이 아니라 **연속적인 품질 점수**이고, 루프가 그 점수의 피드백을 보고 자기 출력을 교정한다. 이는 세미나용 라이브 데모이자 loop engineering 레퍼런스 구현이다.

## 2. 목표 / 비목표

**목표**
- 서버 측에서 전체 루프를 실행(브라우저는 진행 상황을 스트림으로 구독만 함).
- Generator(SVG 생성)와 Evaluator(유사도 채점) 모델을 **분리**해 각각 env로 지정 — 평가자가 생성자의 맹점을 덜 물려받게 함.
- Gemini 모델명과 API 키를 **환경변수**로 주입(클라이언트에 키 노출 금지).
- perceptual 점수(LLM 비전)와 pixel 점수(기계 메트릭) **이중 메트릭** 표시.
- 반복별 best 보존, **다섯 가지 종료 조건**(목표 점수 / plateau / 최대 반복 / 시간 초과 / 중단), 중단(abort) 지원.
- 반복별 SVG·점수·피드백을 **현재 진행건에 한해 메모리에 휘발성**으로 보관 후 스트림 전송.
- **타겟 의미 분석 반영:** 루프 시작 시 타겟이 *무엇인지*(주제·주요 요소·배치·색·구도)를 Evaluator(Pro)로 **1회 분석**하고, 그 분석을 **매 생성에 영구 가이드**로 Generator(Flash)에 전달 → 픽셀 덩어리가 아니라 "무엇"을 재현(품질↑). 분석 결과는 UI에 표시.
- **폐기 후보 학습:** 폐기된 후보의 평가(렌더·점수·issues)를 다음 생성에 전달해 같은 실패를 반복하지 않게 한다(`lastRejected`).
- **반복별 이미지 갤러리(현재 실행 한정):** 각 반복의 후보 렌더를 점수와 함께 보관하고 **점수 내림차순**으로 표시. best만이 아니라 진행 중인 작업의 모든 반복 이미지를 본다. 새 작업 시작 시 초기화.

**비목표 (v1에서 만들지 않음)**
- DB/Redis 등 영속 저장, **실행 히스토리(세션·영속 모두)**, leaderboard.
- 브라우저를 닫아도 계속 도는 진짜 fire-and-forget 백그라운드 잡/큐(스트리밍 요청 수명 내에서만 실행). 향후 확장으로만 표기.
- 사용자 인증, 멀티테넌시, 동시 다중 실행(단일 활성 실행 가정).
- 이미지 생성 모델("Nano Banana" 등) 사용 — Generator는 **SVG 텍스트**를 출력한다.

## 3. 핵심 개념 (구현 정확성에 직결 — 반드시 준수)

1. **항상 best-so-far에서 개선한다.** 다음 반복의 입력은 "직전 결과"가 아니라 "지금까지 점수가 가장 높은 후보(base)"의 SVG/렌더/피드백이다. 직전 결과 기반으로 개선하면 나쁜 결과가 누적돼 점수가 하락한다(과거 버그). 후보가 base보다 나을 때만 base를 교체한다(reject-worse).
2. **퇴보 후보는 폐기**하되 기록은 남긴다(차트/로그의 정직한 궤적). base는 그대로 두고 다음 반복도 base에서 재탐색.
3. **Generator는 보존 우선 + 실패 학습.** best SVG에서 **최소 편집**으로 피드백 항목만 수정(전체 재작도 금지). 또한 **직전에 폐기된 후보의 평가(렌더·점수·issues)를 다음 생성에 전달**해, 같은 실패를 반복하지 않고 다른 방향을 시도하게 한다(`lastRejected`). 모델은 호출마다 무상태이므로 이 정보를 명시적으로 넣어줘야 학습이 된다.
4. **Evaluator는 기준-앵커 채점.** 매번 같은 척도(앵커된 점수 구간), JSON으로만 응답. base가 있으면 **현재 best 이미지와 그 확정 점수(`base.score`)를 기준(anchor)으로 제시**하고, 모델은 **후보만** 같은 척도로 채점한다(best는 다시 채점하지 않음 → 베스트 점수가 호출마다 출렁이지 않음). 채택은 상위에서 `후보점수 > base.score`. 표시·결정·유지값이 모두 일치한다. 벡터 추상화 특성상 사진 디테일이 아니라 구도·색·비율·핵심 형태 일치를 본다.
5. **best 점수는 단조 증가(구조적 보장).** 채택은 `후보점수 > base.score`일 때만 일어나므로, `base.score`는 채택 때마다 반드시 증가한다(floor 불필요). 차트의 best 라인은 절대 떨어지지 않는다.

## 4. 기술 스택

- **Next.js 15 (App Router) + TypeScript**. 배포 타깃은 **로컬 개발 위주**(향후 Vercel/자체 호스팅 확장 가능 — §10).
- **LLM:** Gemini, `@google/genai` SDK. structured output(`responseMimeType: "application/json"` + `responseSchema`) + 멀티모달 이미지 입력(`inlineData`).
- **서버 측 SVG 래스터화:** `@resvg/resvg-js` (SVG 문자열 → PNG buffer). headless browser 미사용.
- **이미지 정규화 / 픽셀 추출:** `sharp` (타겟 정규화, raw RGB 추출로 pixel 메트릭 계산).
- **스키마/검증:** `zod`. **서버 비밀 가드:** `server-only`.
- **프런트 차트:** `recharts`. 상태관리 `zustand`(run store).
- **테스트:** `node:test` + `tsx`(`pnpm test`). 타입체크 `tsc --noEmit`(`pnpm typecheck`).
- 네이티브 모듈 주의: `@resvg/resvg-js`, `sharp` 모두 native binary. `next.config.ts`의 `serverExternalPackages`로 처리. 배포 시 prebuilt 동작 검증 필요. 문제 시 대안: `@napi-rs/canvas` 또는 `svg2png-wasm`(WASM).

## 5. 환경 변수

서버 전용. 클라이언트 번들에 노출 금지(`NEXT_PUBLIC_` 접두사 사용 금지). 오직 `lib/config.ts` 에서만 읽는다.
env 는 **서버 부팅 시점에 1회** 로드되고 `getConfig()` 결과는 프로세스 내 캐시된다 → **env 변경 시 dev 서버 재시작 필요.**

```dotenv
# === 필수 ===
GEMINI_API_KEY=

# 모델 분리 (둘 다 vision-capable Gemini 모델이어야 함)
# 본 프로젝트 기본: Generator=Flash(빠름/저렴), Evaluator=Pro(채점 품질↑).
GEMINI_GENERATOR_MODEL=gemini-3.5-flash
GEMINI_EVALUATOR_MODEL=gemini-3.1-pro-preview

# === 선택(루프 기본값/안전장치) ===
DEFAULT_TARGET_SCORE=88          # UI에서 override 가능
DEFAULT_MAX_ITERATIONS=8         # UI에서 override 가능
MAX_ITERATIONS_HARD_CAP=20       # 서버 강제 상한(비용 폭주 방지)
PLATEAU_PATIENCE=3               # 연속 미개선 N회면 종료
LOOP_MAX_DURATION_MS=480000      # 루프 전체 시간 상한
RENDER_SIZE=512                  # SVG/이미지 정규화 정사각 크기 (디테일 여유)
PIXEL_COMPARE_SIZE=96            # pixel 메트릭 계산 해상도
GEMINI_MAX_RETRIES=3             # 429/5xx/타임아웃 백오프 재시도
GEMINI_TIMEOUT_MS=60000          # 호출당 타임아웃 (느린 모델/복잡 이미지면 상향)

# === 업로드 제약 ===
MAX_UPLOAD_BYTES=8388608         # 8MB
```

- API 키와 모델명만 env 필수. **목표 점수/최대 반복**은 요청 본문(UI)에서 받되 위 DEFAULT를 fallback으로 사용.
- 부팅 시 필수 env 검증(없으면 명확한 에러). `.env.example` 동봉.
- generator의 모델 호출 파라미터(temperature/maxOutputTokens/thinkingBudget)는 env가 아니라 코드(`generator.ts`)에 둔다 — 상세는 §9.1.

## 6. 디렉토리 구조 (현행)

```
app/
  layout.tsx                    # 루트 레이아웃
  page.tsx                      # 단일 페이지 UI (컴포넌트 조립)
  globals.css                   # 전역 스타일(다크 테마)
  api/loop/route.ts             # POST: 이미지+params → SSE 스트림 (Node runtime, 업로드 검증, abort)
lib/
  config.ts                     # env 로드/검증 (server-only, 서버 비밀 단일 진입점)
  gemini/
    client.ts                   # GoogleGenAI 초기화 + per-call 타임아웃 + 백오프 재시도 + 에러 정제
    analyzer.ts                 # analyzeImage(targetPng, signal) → 타겟 의미 분석 텍스트 (Pro, 루프 시작 1회)
    generator.ts                # generateSvg(input, signal) → svg 텍스트 (analysis 가이드 포함)
    evaluator.ts                # evaluate(input, signal) → {score, issues} (기준-앵커/absolute)
  render/
    rasterize.ts                # rasterize(svg, size) → PNG buffer (resvg + ensureSvgSize)
    normalize.ts                # normalizeToSquare(input, size) → PNG (sharp, 흰 배경 flatten)
  metric/pixel.ts               # pixelSimilarity(a, b, size) → 0-100 (sharp raw RGB MAD)
  loop/
    orchestrator.ts             # runLoop(...) 순수 로직, I/O는 콜백/주입으로 분리
    types.ts                    # LoopEvent, LoopConfig, GeminiPort, RenderPort, EvalVerdict, EvaluatorInput …
  util/svg.ts                   # extractSvg, ensureSvgSize
  util/sse.ts                   # SSE 인코딩 헬퍼
  client/stream.ts              # (클라이언트) fetch streaming + SSE 파서, fileToBase64
components/
  Controls.tsx Stage.tsx(타겟·베스트 + AI 분석 표시) Metric.tsx ConvergenceChart.tsx FeedbackLog.tsx
  IterationGallery.tsx          # 현재 실행의 반복별 이미지(점수순)
  ShotGrid.tsx                  # 반복 이미지 점수순 그리드(presentational)
store/
  runStore.ts                   # zustand: 현재 실행 상태(휘발성) + 반복 shots, 이벤트→상태 매핑
tests/
  orchestrator.test.ts          # node:test + tsx 단위 테스트(불변식 검증)
global.d.ts                     # `*.css` 모듈 선언(tsc 단독 통과용)
```

## 7. 데이터 흐름 & SSE 프로토콜

### 7.1 흐름
1. 클라이언트가 이미지(+ `{targetScore, maxIterations}`)를 `POST /api/loop`로 전송(base64 JSON).
2. 라우트는 먼저 env/업로드(포맷·용량) 검증 후 즉시 `text/event-stream`을 반환하고, 서버에서 `runLoop`를 실행하며 이벤트를 SSE로 push.
3. 클라이언트는 `fetch`의 `response.body` 리더로 스트림을 읽어 store 갱신(EventSource는 GET만 되므로 **POST+fetch streaming** 사용).
4. 중단: 클라이언트가 `AbortController`로 fetch 취소 → 라우트에서 `request.signal.aborted`를 매 스텝 체크해 루프 종료.

### 7.2 이벤트 스키마 (`data:` 한 줄 JSON)
```ts
type LoopEvent =
  | { type: "start"; config: ResolvedConfig }
  | { type: "analysis"; text: string }              // 타겟 의미 분석(루프 시작 1회)
  | { type: "phase"; n: number; phase: "analyzing" | "generating" | "rendering" | "evaluating" }
  | { type: "candidate"; n: number; svg: string; renderPng: string /*b64*/; pixel: number }
  | { type: "evaluated"; n: number; score: number; baseScore: number | null /*비교 기준=유지 베스트 점수*/; issues: string[]; improved: boolean }
  | { type: "best"; n: number; score: number; pixel: number; renderPng: string /*b64*/ }
  | { type: "skip"; n: number; reason: string }     // SVG 추출 실패 등 — base 유지, 다음 반복 재시도
  | { type: "done"; reason: "target" | "plateau" | "maxIter" | "timeout" | "aborted"; best: BestSnapshot | null }
  | { type: "error"; message: string };             // 일시 실패(타임아웃 포함) — 표시 후 루프 계속
```
- `renderPng`은 data URL 없이 base64만 보내고 클라이언트가 `data:image/png;base64,` 접두. 페이로드 절감 위해 best/candidate 렌더는 RENDER_SIZE 기준.
- `evaluated.score`는 후보의 **절대점수**(차트 perceptual 라인, 출렁임). `best.score`는 **단조 비감소** best(§3.5).

## 8. 핵심 알고리즘 (orchestrator 의사코드)

```
runLoop({ targetPng, cfg, gemini, render, emit, signal, now }):
  base = null            # { svg, renderPng, issues, score, pixel, n }
  plateau = 0; lastRejected = null   # lastRejected = 직전 폐기 후보 { renderPng, score, issues }
  emit start
  startTs = now()

  # 타겟 의미 분석 1회(비치명: 실패하면 analysis=null 로 진행, abort 면 done)
  analysis = null
  if not signal.aborted:
    emit phase(0, analyzing)
    analysis = gemini.analyze(targetPng)              # Pro 모델
    if analysis: emit analysis(text)

  for n in 1..cfg.maxIterations:                      # maxIterations 는 라우트에서 HARD_CAP clamp
    if signal.aborted: emit done(aborted); return
    if now()-startTs > LOOP_MAX_DURATION_MS: emit done(timeout); return
    try:
      emit phase(n, generating)
      svgText = gemini.generator({ targetPng, base, lastRejected, analysis })  # base==null이면 최초
      svg = extractSvg(svgText)                        # 첫 <svg> ~ 마지막 </svg>
      if !svg: emit skip(n); continue                  # 추출 실패 → base 유지, 다음 반복 재시도

      emit phase(n, rendering)
      renderPng = render.rasterize(svg)                # ensureSvgSize 후 resvg
      pixel = render.pixelSimilarity(targetPng, renderPng)   # sharp, 0-100
      emit candidate(n, svg, renderPng, pixel)

      emit phase(n, evaluating)
      baseScore = base?.score ?? null                  # 비교 기준 = 유지 베스트의 확정 점수(앵커)
      # 기준-앵커 채점: best 이미지 + baseScore 를 기준으로 후보만 채점(best 재채점 안 함)
      ev = gemini.evaluator({ targetPng, candidatePng: renderPng, bestPng: base?.renderPng ?? null, bestScore: baseScore })
      if ev == null: ev = gemini.evaluator(...)        # 1회 재시도
      score  = ev?.score ?? base?.score ?? 0           # 후보 점수(차트 perceptual/표시)
      issues = ev?.issues?.length ? ev.issues : base?.issues ?? ["핵심 형태·색·비율을 타겟에 맞춰 다듬기"]

      # accept = "후보 > 유지 베스트". 표시·결정·유지값이 모두 일치(파싱 실패 시 동점 캐리→reject)
      improved = base == null || (ev != null && score > base.score)
      emit evaluated(n, score, baseScore, issues, improved)
      if improved:
          # accept 는 score > base.score 일 때만 → base.score 는 단조 증가(floor 불필요)
          base = { svg, renderPng, issues, score, pixel, n }
          emit best(n, score, pixel, renderPng); plateau = 0; lastRejected = null
      else:
          # 폐기하되 그 평가를 다음 생성에 전달(실패 학습 — 반복 회피)
          plateau += 1; lastRejected = { renderPng, score, issues }

      if base.score >= cfg.targetScore: emit done(target, base); return
      if plateau >= PLATEAU_PATIENCE:   emit done(plateau, base); return
    catch err:
      if isAbortError(err) or signal.aborted: emit done(aborted, base); return
      emit error(err.message)                          # 타임아웃 등 일시 실패 — 다음 반복 계속
  emit done(maxIter, base)
```

불변식: `best` 점수는 단조 비감소. 차트의 perceptual/pixel은 출렁여도 best 라인은 떨어지지 않는다.

## 9. Gemini 호출 명세

### 9.1 Analyzer (`lib/gemini/analyzer.ts`)
- 모델: `GEMINI_EVALUATOR_MODEL`(Pro — 이해를 담당). 루프 시작 시 **1회만** 호출(타겟은 고정).
- 입력: `[ inlineData(targetPng), 분석 지시 ]`. `temperature=0.2`, `maxOutputTokens≈1024`, `thinkingBudget=512`(지연 억제).
- 출력: 4~6줄 plain text — 주제(무엇인지)·주요 요소와 배치·주요 색(hex)·구도/배경. 마크다운 금지.
- 결과는 generator 의 **영구 가이드**(`GeneratorInput.analysis`)로 매 생성에 전달된다.
- 실패는 **비치명**(null → 이미지만으로 생성). 외부 abort 만 상위로 전파.

### 9.2 Generator (`lib/gemini/generator.ts`)
- 모델: `GEMINI_GENERATOR_MODEL`(기본 Flash). 출력: SVG **텍스트**.
- 입력 parts(분석 결과를 **항상 포함** — `analysis` 가 있으면 "What the target depicts: …" 블록을 앞에 붙임):
  - 최초: `[ inlineData(targetPng), text(analysis + "Recreate this target image as faithful SVG vector art.") ]`
  - 개선: `[ "TARGET:", inlineData(targetPng), "CURRENT best render:", inlineData(base.renderPng), (lastRejected? "PREVIOUS REJECTED attempt:", inlineData(lastRejected.renderPng)), text(analysis + 베스트 SVG 코드 + best 피드백 + (lastRejected 있으면) "직전 시도 N점(베스트 M보다 낮음), 문제는 […], 반복 말고 다른 방향") ]`
  - 폐기 후보의 평가(`lastRejected`)를 넣어 **실패를 학습**시킨다(같은 변경 반복 회피).
- **호출 파라미터(중요 — 코드에 하드코딩):**
  - `temperature` 적응형: 최초 **0.8**(탐색) / 개선 **0.45** / **폐기 직후 0.55**(같은 시도 반복을 피해 다른 방향을 시도하도록 탐색 여지를 약간 넓힘 — "다른 방향" 지시와 함께).
  - `maxOutputTokens = 32768`. **Gemini는 maxOutputTokens에 thinking 토큰을 포함**한다. 작게 두면 복잡한 이미지에서 thinking이 예산을 잠식해 `</svg>` 도달 전 잘려(`finishReason: MAX_TOKENS`) extractSvg가 실패한다 → 넉넉히 둔다.
  - `thinkingBudget = 2048`. thinking을 살려 "맞는 부분 유지, 피드백만 수정" 계획을 세워 퇴보를 줄이되, AUTOMATIC(-1)은 복잡 이미지에서 ~4k 토큰(20s+)을 써 per-call 타임아웃을 유발하므로 예산을 묶어 ~8s로 단축. (속도 우선이면 0, 품질 우선이면 상향 가능.)
- system instruction 요지(English 유지) — **"먼저 무엇인지 이해 후 재현", 표현 상한 완화**:
  > Recreate raster images as faithful SVG vector art. viewBox="0 0 320 320". First understand WHAT the image depicts (subject + parts), then reproduce it recognizably — not just colored blobs. Use however many primitives the subject needs (rect/circle/ellipse/polygon and especially <path> curves; gradients/opacity encouraged). ~40-150 elements typical; always close </svg>. When improving, START from the provided best SVG and make the SMALLEST edit that addresses the feedback; copy other elements verbatim. If told a previous attempt regressed, do NOT repeat that change — try a DIFFERENT adjustment. Output ONLY raw SVG from <svg to </svg>.
- 후처리: `extractSvg`로 마크다운/잡텍스트 제거.

### 9.3 Evaluator (`lib/gemini/evaluator.ts`)
- 모델: `GEMINI_EVALUATOR_MODEL`(기본 Pro). `temperature = 0`, `thinkingBudget = 512`(Pro 채점 지연 억제). structured output 강제. 스키마는 **공통** `{ score:int, issues:string[] }`.
- **두 모드** (`bestPng`+`bestScore` 유무로 분기). 어느 쪽이든 **후보만** 채점한다:
  - **absolute** (최초 반복): parts `[ "IMAGE A:", target, "IMAGE B:", candidate, rubric ]`. 후보의 절대 유사도.
  - **anchored(기준-앵커)** (best 있음): parts `[ "IMAGE A:", target, "IMAGE REFERENCE:", best, "IMAGE CANDIDATE:", candidate, rubric(bestScore) ]`.
    REFERENCE(=현재 best) 이미지와 그 **확정 점수 `bestScore`** 를 기준으로 제시하고, 후보를 같은 척도로 채점한다.
    **REFERENCE는 다시 채점하지 않는다** → 베스트 점수가 호출마다 출렁이지 않음(과거 버그). 채택은 상위에서 `score > base.score`.
- rubric 요지: 사진 디테일 말고 구도·주요 색·비율·핵심 형태 일치도. **앵커된 점수 구간**으로 일관성 확보:
  `90-100 거의 완벽 / 75-89 양호(사소한 차이) / 55-74 인지 가능하나 여러 차이 / 35-54 큰 형태·색 어긋남 / 0-34 빈약`.
  anchored는 "후보가 REFERENCE보다 타겟에 더 가까우면 `bestScore`보다 높게, 덜 가까우면 낮게"를 명시. `issues`는 **구체적·공간적**(요소·위치·이동/크기/색 hex)으로 2~4개 — 막연한 조언("비율 개선") 금지.
- 파싱(`parseVerdict`): schema 덕에 대부분 성공. 실패 시 본문에서 `{...}` 추출 후 재파싱, 그래도 실패면 null(상위에서 캐리/재시도). 점수 0–100 clamp, issues 최대 4개.

### 9.4 공통 (`lib/gemini/client.ts`)
- `generateContentWithRetry`: 429/5xx → 지수 백오프(`GEMINI_MAX_RETRIES`). 호출당 `AbortSignal.timeout(GEMINI_TIMEOUT_MS)`.
- **타임아웃 ≠ 사용자 abort (중요):** SDK는 per-call 타임아웃도 `name="AbortError"`로 던진다. 따라서 **외부(요청) signal이 abort된 경우만** abort로 전파해 루프를 `done(aborted)`로 끝내고, 그 외 `AbortError`(=per-call 타임아웃)는 재시도 후 소진 시 **일반 Error**로 던져 `error` 이벤트로 표시(루프는 계속). 이 구분을 빠뜨리면 타임아웃이 "중단됨"으로 오표시된다(§14 참조).
- Gemini의 장황한 JSON 에러는 `cleanError`로 사람이 읽을 메시지로 정제.
- 클라이언트는 키를 절대 받지 않는다.

## 10. 확정된 결정 & 신규 결정 원칙 (Resolved Decisions)

**신규/모호한 결정 원칙:** 새로운 모호한 선택이 생기면 추측으로 메우지 말고 사용자에게 확인하고, 결정되면 본 문서에 반영한다(§0).

**확정된 결정** (착수 시 확인 완료):
1. **배포 타깃:** 당분간 **로컬 개발 위주**. (Vercel은 함수 `maxDuration` 제한 주의 — `route.ts`에 `maxDuration=300` 두었으나 로컬엔 무관. 장시간 무인 실행이 핵심이면 자체 Node 서버/컨테이너.)
2. **스트리밍:** **POST + fetch streaming**(단일 요청, AbortController 중단).
3. **Gemini 모델:** Generator=`gemini-3.5-flash`, Evaluator=`gemini-3.1-pro-preview`(.env로 교체 가능).
4. **업로드 제약:** PNG·JPG·WebP, ≤8MB, HEIC/HEIF 거부(sharp metadata로 실제 포맷 검증).
5. **동시성:** 단일 활성 실행 가정.
6. **render 라이브러리:** `@resvg/resvg-js`.

## 11. 현재 상태 / 구현 단계 (Phase)

전 단계 **구현 완료**. (1) Scaffold/config/.env.example, (2) 서버 프리미티브(rasterize/normalize/pixel), (3) Gemini 래퍼(generator/evaluator), (4) 순수 `runLoop` + 단위 테스트, (5) `POST /api/loop` SSE + abort, (6) 프런트(업로드→스트림→Stage/Metric/ConvergenceChart/FeedbackLog/Controls), (7) 견고화(백오프/타임아웃/에러)·README.

## 12. 수용 기준 (Acceptance Criteria)

- env(`GEMINI_API_KEY`, 두 모델명)만 설정하면 로컬에서 동작.
- 동일 입력에서 **best 점수가 반복에 따라 절대 하락하지 않음**(채택은 `후보 > base.score`일 때만 → 단조 증가가 구조적으로 보장; 회귀 방지 테스트 포함).
- 목표 점수/plateau/최대 반복/timeout/abort 다섯 종료 사유가 모두 정상 발생·표시.
- Evaluator 응답이 항상 `{score:int 0-100, issues:string[]}`로 귀결(스키마+폴백). 채택은 유지 베스트 점수를 기준으로 한 비교.
- API 키가 클라이언트 번들/네트워크 응답에 절대 포함되지 않음.
- 중단 시 진행 중인 스텝 종료 후 1스텝 내 정지. **타임아웃은 abort로 오표시되지 않음.**
- 차트에 perceptual(출렁임)·pixel·monotonic best·목표선이 함께 표시.

## 13. 코드 컨벤션

- 문서/주석 한국어 산문, 기술 용어는 영어 원문 유지.
- 함수는 순수성 우선(`runLoop`는 I/O를 콜백/주입으로 분리)해 테스트 용이성 확보.
- 서버 비밀(키/모델/튜너블)은 `lib/config.ts` 한 곳에서만 읽는다. 서버 전용 모듈은 `import "server-only"`.
- `tsconfig` 에 `noUnusedLocals`/`noUnusedParameters` 활성 — 미사용 변수/임포트/매개변수는 `pnpm typecheck` 가 즉시 잡는다(미사용 매개변수는 `_` 접두로 허용). 내부 전용 함수는 export 하지 않는다.
- **코드를 바꾸면 이 문서도 바꾼다(§0).**
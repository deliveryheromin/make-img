/**
 * 루프 전반에서 공유하는 타입.
 *
 * 이벤트 스키마는 CLAUDE.md §7.2 의 SSE 프로토콜과 1:1 대응한다.
 * renderPng 는 네트워크 페이로드에서 항상 **base64 문자열**(data: 접두 없음)이고,
 * 클라이언트가 `data:image/png;base64,` 를 붙인다.
 */

/** 루프 시작 시 클라이언트에 echo 하는 확정 설정(비밀 제외). */
export interface ResolvedConfig {
  targetScore: number;
  /** hard cap 으로 이미 clamp 된 값. */
  maxIterations: number;
  plateauPatience: number;
  renderSize: number;
  generatorModel: string;
  evaluatorModel: string;
}

export type DoneReason = "target" | "plateau" | "maxIter" | "timeout" | "aborted";

export type Phase = "analyzing" | "generating" | "rendering" | "evaluating";

/** 종료 시 전달하는 best 후보 스냅샷(클라이언트 표시용). */
export interface BestSnapshot {
  n: number;
  score: number;
  pixel: number;
  svg: string;
  /** base64 (no data: prefix) */
  renderPng: string;
}

export type LoopEvent =
  | { type: "start"; config: ResolvedConfig }
  | { type: "analysis"; text: string }
  | { type: "phase"; n: number; phase: Phase }
  | { type: "candidate"; n: number; svg: string; renderPng: string; pixel: number }
  | { type: "evaluated"; n: number; score: number; baseScore: number | null; issues: string[]; improved: boolean }
  | { type: "best"; n: number; score: number; pixel: number; renderPng: string }
  | { type: "skip"; n: number; reason: string }
  | { type: "done"; reason: DoneReason; best: BestSnapshot | null }
  | { type: "error"; message: string };

export type Emit = (event: LoopEvent) => void;

/**
 * Evaluator 입력.
 * bestPng/bestScore 가 있으면 **기준-앵커 채점**(현재 best 이미지와 그 확정 점수를
 * 기준으로 제시하고 후보를 같은 척도로 채점). 없으면 absolute(최초 반복).
 * best 이미지를 다시 채점하지 않으므로 베스트 점수가 호출마다 출렁이지 않는다.
 */
export interface EvaluatorInput {
  targetPng: Buffer;
  candidatePng: Buffer;
  /** 현재 best 렌더(최초 반복엔 null). */
  bestPng: Buffer | null;
  /** 현재 best 의 확정 점수(앵커). 최초 반복엔 null. */
  bestScore: number | null;
}

/**
 * Evaluator 채점 결과 — 후보의 타겟 대비 유사도 점수(0–100)와 개선 제안.
 * 채택 판정은 상위(orchestrator)에서 `score > base.score`(유지 베스트 점수)로 한다.
 */
export interface EvalVerdict {
  score: number;
  issues: string[];
}

/** runLoop 가 내부에서 보존하는 "지금까지 최고" 후보. */
export interface Base {
  svg: string;
  /** svg 를 RENDER_SIZE 로 래스터화한 PNG buffer. */
  renderPng: Buffer;
  issues: string[];
  score: number;
  pixel: number;
  n: number;
}

/** Generator 호출 입력. base 가 null 이면 최초 생성. */
export interface GeneratorInput {
  targetPng: Buffer;
  base: { renderPng: Buffer; svg: string; issues: string[]; score: number } | null;
  /**
   * 직전에 폐기된 후보(있으면): 렌더·점수·평가.
   * 같은 시도를 반복하지 않고 다른 방향을 시도하도록 generator 에 전달한다.
   * 채택 직후나 최초 반복에는 null.
   */
  lastRejected: { renderPng: Buffer; score: number; issues: string[] } | null;
  /** 타겟의 의미 분석(주제·요소·색·구도). 매 생성에 영구 가이드로 전달. 없으면 null. */
  analysis: string | null;
}

/**
 * runLoop 에 주입하는 Gemini 포트.
 * 테스트에서는 mock 구현으로 교체해 I/O 없이 루프 로직을 검증한다.
 */
export interface GeminiPort {
  /** 타겟이 무엇인지 의미 분석(루프 시작 시 1회). 실패 시 null(비치명). */
  analyze(targetPng: Buffer): Promise<string | null>;
  /** SVG 텍스트(마크다운 등 포함 가능 — 상위에서 extractSvg). */
  generator(input: GeneratorInput): Promise<string>;
  /** 채점 결과 또는 파싱 실패 시 null. */
  evaluator(input: EvaluatorInput): Promise<EvalVerdict | null>;
}

/** 서버 프리미티브 포트(테스트에서 mock 가능). */
export interface RenderPort {
  /** SVG 문자열 → PNG buffer (RENDER_SIZE). */
  rasterize(svg: string): Buffer | Promise<Buffer>;
  /** 두 PNG 의 픽셀 유사도 0–100. */
  pixelSimilarity(a: Buffer, b: Buffer): Promise<number>;
}

/** runLoop 설정(이미 hard cap clamp 등이 반영된 값). */
export interface LoopConfig {
  targetScore: number;
  maxIterations: number;
  plateauPatience: number;
  loopMaxDurationMs: number;
  renderSize: number;
  generatorModel: string;
  evaluatorModel: string;
}

import { extractSvg } from "@/lib/util/svg";
import type {
  Base,
  BestSnapshot,
  Emit,
  GeminiPort,
  LoopConfig,
  RenderPort,
} from "./types";

const DEFAULT_ISSUE = "핵심 형태·색·비율을 타겟에 맞춰 다듬기";

export interface RunLoopArgs {
  targetPng: Buffer;
  cfg: LoopConfig;
  gemini: GeminiPort;
  render: RenderPort;
  emit: Emit;
  signal?: AbortSignal;
  /** 테스트용 시간 주입(기본 Date.now). */
  now?: () => number;
}

function isAbortError(err: unknown): boolean {
  return (err as { name?: string } | undefined)?.name === "AbortError";
}

function snapshot(b: Base): BestSnapshot {
  return {
    n: b.n,
    score: b.score,
    pixel: b.pixel,
    svg: b.svg,
    renderPng: b.renderPng.toString("base64"),
  };
}

/**
 * evaluator-optimizer 루프. **항상 best-so-far(base)에서 개선**하며,
 * 후보가 base 보다 높을 때만 base 를 교체(reject-worse)한다.
 * 불변식: emit 되는 best 점수는 단조 비감소.
 *
 * 순수성을 위해 모든 I/O(LLM, 렌더, 시간, 이벤트)는 인자로 주입한다.
 */
export async function runLoop(args: RunLoopArgs): Promise<void> {
  const { targetPng, cfg, gemini, render, emit, signal } = args;
  const now = args.now ?? Date.now;

  emit({
    type: "start",
    config: {
      targetScore: cfg.targetScore,
      maxIterations: cfg.maxIterations,
      plateauPatience: cfg.plateauPatience,
      renderSize: cfg.renderSize,
      generatorModel: cfg.generatorModel,
      evaluatorModel: cfg.evaluatorModel,
    },
  });

  let base: Base | null = null;
  let plateau = 0;
  // 직전에 폐기된 후보(렌더·점수·평가). 다음 생성에 "이건 더 나빴으니 반복 말라"로 전달.
  let lastRejected: { renderPng: Buffer; score: number; issues: string[] } | null = null;
  const startTs = now();

  // --- 타겟 의미 분석(1회). generator 의 영구 가이드로 쓰인다. ---
  let analysis: string | null = null;
  if (!signal?.aborted) {
    try {
      emit({ type: "phase", n: 0, phase: "analyzing" });
      analysis = await gemini.analyze(targetPng);
      if (analysis) emit({ type: "analysis", text: analysis });
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        emit({ type: "done", reason: "aborted", best: null });
        return;
      }
      // 분석 실패는 비치명 — 이미지만으로 진행.
    }
  }

  for (let n = 1; n <= cfg.maxIterations; n++) {
    if (signal?.aborted) {
      emit({ type: "done", reason: "aborted", best: base ? snapshot(base) : null });
      return;
    }
    if (now() - startTs > cfg.loopMaxDurationMs) {
      emit({ type: "done", reason: "timeout", best: base ? snapshot(base) : null });
      return;
    }

    try {
      // --- generating ---
      emit({ type: "phase", n, phase: "generating" });
      const svgText = await gemini.generator({
        targetPng,
        base: base
          ? {
              renderPng: base.renderPng,
              svg: base.svg,
              issues: base.issues,
              score: base.score,
            }
          : null,
        lastRejected,
        analysis,
      });
      const svg = extractSvg(svgText);
      if (!svg) {
        emit({ type: "skip", n, reason: "SVG 추출 실패 — 다음 반복에서 재시도" });
        // base·lastRejected 는 유지(이번엔 평가 자체를 못 했으므로). 다음 반복도 base 에서 재탐색.
        continue;
      }

      // --- rendering ---
      emit({ type: "phase", n, phase: "rendering" });
      const renderPng = await render.rasterize(svg);
      const pixel = await render.pixelSimilarity(targetPng, renderPng);
      const renderB64 = renderPng.toString("base64"); // candidate/best 에서 재사용.
      emit({ type: "candidate", n, svg, renderPng: renderB64, pixel });

      // --- evaluating (기준-앵커: 유지 베스트 점수를 기준으로 후보만 채점) ---
      emit({ type: "phase", n, phase: "evaluating" });
      // 비교 기준 = 현재 유지 베스트의 확정 점수(앵커). best 를 다시 채점하지 않는다.
      const baseScore: number | null = base?.score ?? null;
      const evalInput = {
        targetPng,
        candidatePng: renderPng,
        bestPng: base?.renderPng ?? null,
        bestScore: baseScore,
      };
      let ev = await gemini.evaluator(evalInput);
      if (ev === null) ev = await gemini.evaluator(evalInput); // 1회 재시도
      const score: number = ev?.score ?? base?.score ?? 0;
      const issues: string[] =
        ev?.issues && ev.issues.length > 0
          ? ev.issues
          : (base?.issues ?? [DEFAULT_ISSUE]);

      // accept = 후보 점수 > 유지 베스트 점수. 표시·결정·유지값이 모두 일치한다.
      // (파싱 실패로 ev 가 null 이면 score 는 base 점수 캐리 → 동점이라 reject.)
      const improved = base === null || (ev !== null && score > base.score);
      emit({ type: "evaluated", n, score, baseScore, issues, improved });

      if (improved) {
        // accept 는 score > base.score 일 때만 일어나므로 best 점수는 단조 증가한다(floor 불필요).
        base = { svg, renderPng, issues, score, pixel, n };
        emit({ type: "best", n, score, pixel, renderPng: renderB64 });
        plateau = 0;
        lastRejected = null; // 채택됐으니 직전 폐기 기록 초기화.
      } else {
        // 퇴보 후보는 폐기(base 유지)하되, 그 평가를 다음 생성에 넘겨 실패를 학습(반복 회피).
        plateau += 1;
        lastRejected = { renderPng, score, issues };
      }

      // 종료 조건(이 시점 base 는 항상 non-null).
      if (base && base.score >= cfg.targetScore) {
        emit({ type: "done", reason: "target", best: snapshot(base) });
        return;
      }
      if (plateau >= cfg.plateauPatience) {
        emit({ type: "done", reason: "plateau", best: base ? snapshot(base) : null });
        return;
      }
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) {
        emit({ type: "done", reason: "aborted", best: base ? snapshot(base) : null });
        return;
      }
      // 일시적 실패일 수 있으므로 이벤트로 알리고 다음 반복 계속(반복 한도 내).
      emit({
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  emit({ type: "done", reason: "maxIter", best: base ? snapshot(base) : null });
}

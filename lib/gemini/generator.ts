import "server-only";
import { createPartFromBase64, type PartUnion } from "@google/genai";
import { getConfig } from "@/lib/config";
import { generateContentWithRetry } from "./client";
import type { GeneratorInput } from "@/lib/loop/types";

/** PNG buffer → inlineData Part. */
function imagePart(png: Buffer): PartUnion {
  return createPartFromBase64(png.toString("base64"), "image/png");
}

function systemInstruction(renderSize: number): string {
  return [
    "You recreate raster images as faithful SVG vector art.",
    `Use viewBox="0 0 ${renderSize} ${renderSize}".`,
    "First understand WHAT the image depicts (subject + parts), then reproduce that — not just colored blobs.",
    "Reproduce it as recognizably as possible: correct subject, its distinct parts, proportions, layout, and colors.",
    "Use however many primitives the subject needs (rect, circle, ellipse, polygon, and especially <path> with curves for organic/complex shapes); gradients and varying opacity are encouraged for realism.",
    "Aim for a clean, well-structured SVG (roughly 40-150 elements is typical); always close with </svg>.",
    "When improving, START from the provided best SVG code and make the SMALLEST edit that addresses the feedback; copy all other elements VERBATIM. Never regenerate from scratch.",
    "If told a previous attempt regressed, do NOT repeat that change — try a DIFFERENT adjustment.",
    "Output ONLY raw SVG from <svg to </svg>. No markdown fences, no commentary.",
  ].join(" ");
}

/** 분석 텍스트를 프롬프트용 블록으로(없으면 빈 문자열). */
function analysisBlock(analysis: string | null): string {
  return analysis
    ? `What the target depicts (use this understanding to reproduce the subject faithfully):\n${analysis}\n`
    : "";
}

/**
 * 타겟(+ best 후보/피드백)을 받아 SVG 텍스트를 생성.
 * 반환은 원문 텍스트(마크다운 등 포함 가능) — 상위에서 extractSvg 로 정제한다.
 */
export async function generateSvg(
  input: GeneratorInput,
  signal?: AbortSignal,
): Promise<string> {
  const { generatorModel, renderSize } = getConfig();

  const analysis = analysisBlock(input.analysis);

  let parts: PartUnion[];
  if (input.base === null) {
    // 최초: 타겟 + 의미 분석을 주고 충실히 재현 지시.
    parts = [
      imagePart(input.targetPng),
      [
        analysis,
        "Recreate this target image as faithful SVG vector art, reproducing the subject above.",
      ]
        .filter(Boolean)
        .join("\n"),
    ];
  } else {
    const base = input.base;
    const feedback = base.issues.length
      ? base.issues.map((s, i) => `${i + 1}. ${s}`).join("\n")
      : "Refine major shapes, colors, and proportions to better match the target.";

    // 직전 폐기 후보의 평가를 반영 — 같은 실패를 반복하지 않게 학습시킨다.
    const rejected = input.lastRejected;
    const rejectedNote = rejected
      ? [
          `Your PREVIOUS attempt (shown above as REJECTED) scored ${rejected.score}, WORSE than the current best (${base.score}).`,
          rejected.issues.length
            ? `What was still wrong with it: ${rejected.issues.join("; ")}.`
            : "",
          "That change did NOT help. Do NOT repeat it — try a DIFFERENT adjustment to the best SVG.",
        ]
          .filter(Boolean)
          .join(" ")
      : "";

    parts = [
      "TARGET image:",
      imagePart(input.targetPng),
      "CURRENT best SVG render (your starting point):",
      imagePart(base.renderPng),
      ...(rejected
        ? ["Your PREVIOUS REJECTED attempt (do not reproduce this):", imagePart(rejected.renderPng)]
        : []),
      [
        analysis,
        "Current best SVG code (edit THIS; keep good parts verbatim):",
        base.svg,
        "",
        "Feedback to address (toward the target):",
        feedback,
        "",
        rejectedNote,
        "Output the improved full SVG.",
      ]
        .filter(Boolean)
        .join("\n"),
    ];
  }

  // 적응형 temperature: 최초는 넓게 탐색(0.8). 개선 단계 0.45.
  // 폐기 직후엔 같은 시도 반복을 피하려 탐색 여지를 약간 넓힌다(0.55) — "다른 방향" 지시와 함께.
  const temperature = input.base === null ? 0.8 : input.lastRejected ? 0.55 : 0.45;

  return generateContentWithRetry({
    model: generatorModel,
    parts,
    systemInstruction: systemInstruction(renderSize),
    temperature,
    // 출력 예산을 넉넉히(32768) 두면 thinking + SVG 가 함께 들어가도 잘리지 않는다.
    // thinking 을 살려두면 "맞는 부분은 유지하고 피드백만 수정"할 계획을 세워 퇴보가 줄어든다.
    // 단, AUTOMATIC(-1) 은 복잡한 이미지에서 thinking 을 과도하게 써(~4k 토큰, 20s+)
    // per-call 타임아웃을 유발했다. 예산을 2048 로 묶어 planning 은 유지하되 ~8s 로 단축한다.
    // (속도 우선이면 0, 품질 우선이면 상향 가능.)
    maxOutputTokens: 32768,
    thinkingBudget: 2048,
    signal,
  });
}

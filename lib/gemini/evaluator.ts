import "server-only";
import { Type, createPartFromBase64, type PartUnion } from "@google/genai";
import { getConfig } from "@/lib/config";
import { generateContentWithRetry } from "./client";
import type { EvalVerdict, EvaluatorInput } from "@/lib/loop/types";

/** 채점 스키마: { score:int, issues:string[] } (absolute·anchored 공용). */
const SCORE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    score: { type: Type.INTEGER },
    issues: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ["score", "issues"],
} as const;

const BANDS = [
  "Use these anchored bands so scoring stays consistent across calls:",
  "90-100 = near-perfect vector match (composition, colors, proportions all right);",
  "75-89 = good match, only minor differences in color/placement/proportion;",
  "55-74 = recognizable but with several notable differences;",
  "35-54 = roughly the right idea but major shapes/colors are off;",
  "0-34 = poor or unrelated.",
].join(" ");

/** issues 를 막연하지 않게 — 요소·위치·수정방향(이동/크기/색 hex)을 구체적으로. */
const CONCRETE_ISSUES =
  "Each issue must be CONCRETE and SPATIAL: name the specific element, its location (top/left/center/bottom-right), and the exact fix " +
  "(e.g. \"move the blue circle up-left\", \"enlarge the head ~20%\", \"recolor background to #cfe8ff\", \"add the missing curved mouth in the lower center\"). " +
  "Avoid vague advice like 'improve proportions' or 'add detail'. List 2 to 4 such edits, most impactful first.";

const ABSOLUTE_RUBRIC = [
  "IMAGE B is a vector (SVG) abstraction of IMAGE A (the target).",
  "Do NOT demand photographic detail. Judge how closely B matches A in: overall composition/layout, dominant colors, proportions, and the major shapes.",
  BANDS,
  "Return a single integer score from 0 to 100, judged strictly by similarity to A — not by how 'nice' B looks.",
  CONCRETE_ISSUES,
  "Respond as JSON only.",
].join(" ");

/**
 * 기준-앵커 채점 rubric. 현재 best 이미지와 그 확정 점수를 기준으로 제시하고,
 * 후보를 같은 척도로 채점한다. best 는 다시 채점하지 않는다(점수 안정성).
 */
function anchoredRubric(bestScore: number): string {
  return [
    "IMAGE A is the target. IMAGE REFERENCE is the best recreation so far;",
    `on a 0-100 similarity scale it scored ${bestScore}. IMAGE CANDIDATE is a new recreation.`,
    "Do NOT demand photographic detail. Judge similarity to A by: overall composition/layout, dominant colors, proportions, and the major shapes.",
    BANDS,
    `Score CANDIDATE's similarity to A on the SAME scale, calibrated against REFERENCE (which is ${bestScore}).`,
    `If CANDIDATE is MORE similar to A than REFERENCE, its score MUST be higher than ${bestScore}; if LESS similar, lower; if equal, ${bestScore}.`,
    "Do NOT re-score REFERENCE — only score CANDIDATE.",
    CONCRETE_ISSUES,
    "Respond as JSON only.",
  ].join(" ");
}

function imagePart(png: Buffer): PartUnion {
  return createPartFromBase64(png.toString("base64"), "image/png");
}

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/** 모델 출력에서 {score, issues} 를 안전하게 파싱. 실패 시 null. 내부 전용. */
function parseVerdict(text: string): EvalVerdict | null {
  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };

  let obj = tryParse(text);
  if (obj === null || typeof obj !== "object") {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) obj = tryParse(text.slice(start, end + 1));
  }
  if (obj === null || typeof obj !== "object") return null;

  const rec = obj as Record<string, unknown>;
  const n = Number(rec.score);
  if (!Number.isFinite(n)) return null;

  const rawIssues = Array.isArray(rec.issues) ? rec.issues : [];
  const issues = rawIssues
    .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .map((s) => s.trim())
    .slice(0, 4);

  return { score: clamp(n), issues };
}

/**
 * 후보를 채점한다(0–100 + 개선 제안).
 * - bestPng/bestScore 가 있으면 **기준-앵커 채점**: best 이미지와 그 확정 점수를 기준으로
 *   후보만 같은 척도로 채점한다. best 를 다시 채점하지 않아 베스트 점수가 출렁이지 않는다.
 *   채택은 상위에서 `score > base.score` 로 판정.
 * - 없으면 **absolute**(최초 반복): 타겟·후보만.
 * structured output 으로 대부분 성공하지만, 파싱 실패 시 null(상위에서 캐리/재시도).
 */
export async function evaluate(
  input: EvaluatorInput,
  signal?: AbortSignal,
): Promise<EvalVerdict | null> {
  const { evaluatorModel } = getConfig();
  const anchored = input.bestPng !== null && input.bestScore !== null;

  const parts: PartUnion[] = anchored
    ? [
        "IMAGE A (target):",
        imagePart(input.targetPng),
        "IMAGE REFERENCE (best recreation so far):",
        imagePart(input.bestPng as Buffer),
        "IMAGE CANDIDATE (new recreation):",
        imagePart(input.candidatePng),
        anchoredRubric(input.bestScore as number),
      ]
    : [
        "IMAGE A (target):",
        imagePart(input.targetPng),
        "IMAGE B (SVG recreation):",
        imagePart(input.candidatePng),
        ABSOLUTE_RUBRIC,
      ];

  const text = await generateContentWithRetry({
    model: evaluatorModel,
    parts,
    responseMimeType: "application/json",
    responseSchema: SCORE_SCHEMA,
    temperature: 0,
    // Pro 평가자의 thinking 을 묶어 호출 지연을 줄인다(채점은 비교적 단순). 0=비활성.
    thinkingBudget: 512,
    signal,
  });

  return parseVerdict(text);
}

import "server-only";
import { createPartFromBase64, type PartUnion } from "@google/genai";
import { getConfig } from "@/lib/config";
import { generateContentWithRetry } from "./client";

const ANALYZE_PROMPT = [
  "You are preparing to recreate this image as SVG vector art.",
  "First understand WHAT the image actually depicts, then describe it so an SVG artist can reproduce it faithfully.",
  "In 4-6 short lines, cover:",
  "1) Subject — what it is (object/scene/logo/character/etc.) and its overall shape silhouette;",
  "2) Major parts — the key elements and where they sit (top/center/left, relative sizes);",
  "3) Colors — dominant colors with approximate hex codes;",
  "4) Composition — background, framing, orientation, any text.",
  "Be concrete and visual. Plain text only, no markdown, no preamble.",
].join(" ");

/**
 * 타겟이 무엇인지 의미 분석(루프 시작 시 1회). 더 강한 Evaluator(Pro) 모델로 이해를 담당한다.
 * 결과는 generator 의 영구 가이드로 쓰인다. 실패 시 null(비치명 — 이미지만으로 생성).
 */
export async function analyzeImage(
  targetPng: Buffer,
  signal?: AbortSignal,
): Promise<string | null> {
  const { evaluatorModel } = getConfig();

  const parts: PartUnion[] = [
    createPartFromBase64(targetPng.toString("base64"), "image/png"),
    ANALYZE_PROMPT,
  ];

  try {
    const text = await generateContentWithRetry({
      model: evaluatorModel,
      parts,
      temperature: 0.2,
      maxOutputTokens: 1024,
      // Pro thinking 을 묶어 1회 분석 지연을 줄인다.
      thinkingBudget: 512,
      signal,
    });
    const trimmed = text.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch (err) {
    // 외부 abort 는 상위로 전파(루프가 aborted 로 종료되게).
    if ((err as { name?: string } | undefined)?.name === "AbortError") throw err;
    // 그 외(타임아웃·파싱 등)는 비치명 — 분석 없이 진행.
    return null;
  }
}

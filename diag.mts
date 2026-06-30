import { createRequire } from "node:module";
import sharp from "sharp";
import { GoogleGenAI, Type, createPartFromBase64, createUserContent, type PartUnion } from "@google/genai";
import { rasterize } from "./lib/render/rasterize";

const require = createRequire(import.meta.url);
const nextEnvPath = require.resolve("@next/env", { paths: [require.resolve("next/package.json")] });
const { loadEnvConfig } = require(nextEnvPath);
loadEnvConfig(process.cwd(), true);

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const gen = process.env.GEMINI_GENERATOR_MODEL!;
const evl = process.env.GEMINI_EVALUATOR_MODEL!;
const img = (b: Buffer): PartUnion => createPartFromBase64(b.toString("base64"), "image/png");

const bg = await sharp({ create: { width: 320, height: 320, channels: 3, background: { r: 240, g: 240, b: 235 } } }).png().toBuffer();
const ov = await Promise.all(
  [
    { c: { r: 30, g: 100, b: 200 }, l: 20, t: 20, w: 120, h: 120 },
    { c: { r: 220, g: 60, b: 60 }, l: 170, t: 40, w: 100, h: 160 },
    { c: { r: 250, g: 200, b: 30 }, l: 60, t: 180, w: 180, h: 90 },
  ].map(async (s) => ({ input: await sharp({ create: { width: s.w, height: s.h, channels: 3, background: s.c } }).png().toBuffer(), left: s.l, top: s.t })),
);
const target = await sharp(bg).composite(ov).png().toBuffer();
const bestPng = rasterize(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320"><rect width="320" height="320" fill="#f0f0eb"/><rect x="20" y="20" width="120" height="120" fill="#1e64c8"/><rect x="170" y="40" width="100" height="160" fill="#dc3c3c"/></svg>`, 320);
const candPng = rasterize(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320"><rect width="320" height="320" fill="#f0f0eb"/><rect x="20" y="20" width="120" height="120" fill="#1e64c8"/></svg>`, 320);

const SCORE_SCHEMA = { type: Type.OBJECT, properties: { score: { type: Type.INTEGER }, issues: { type: Type.ARRAY, items: { type: Type.STRING } } }, required: ["score", "issues"] };
const ANCHORED = "A=target, REFERENCE=best(scored 66), CANDIDATE=new. Score CANDIDATE 0-100 vs A calibrated against REFERENCE(66). Do not re-score REFERENCE. issues=edits. JSON only.";

async function timeit(label: string, fn: () => Promise<unknown>) {
  const t0 = Date.now();
  await fn();
  console.log(`${label.padEnd(40)} ${String(Date.now() - t0).padStart(6)} ms`);
}

console.log("호출별 지연 측정 (1회씩)\n");

await timeit(`analyze (Pro, maxOut 1024, thinking auto)`, () =>
  ai.models.generateContent({ model: evl, contents: createUserContent([img(target), "Describe subject/parts/colors/composition in 4-6 lines. plain text."]), config: { temperature: 0.2, maxOutputTokens: 1024 } }),
);

await timeit(`evaluator anchored (Pro, thinking AUTO=현재)`, () =>
  ai.models.generateContent({ model: evl, contents: createUserContent(["A:", img(target), "REFERENCE:", img(bestPng), "CANDIDATE:", img(candPng), ANCHORED]), config: { temperature: 0, responseMimeType: "application/json", responseSchema: SCORE_SCHEMA } }),
);

await timeit(`evaluator anchored (Pro, thinkingBudget=512)`, () =>
  ai.models.generateContent({ model: evl, contents: createUserContent(["A:", img(target), "REFERENCE:", img(bestPng), "CANDIDATE:", img(candPng), ANCHORED]), config: { temperature: 0, responseMimeType: "application/json", responseSchema: SCORE_SCHEMA, thinkingConfig: { thinkingBudget: 512 } } }),
);

await timeit(`evaluator anchored (Pro, thinkingBudget=0)`, () =>
  ai.models.generateContent({ model: evl, contents: createUserContent(["A:", img(target), "REFERENCE:", img(bestPng), "CANDIDATE:", img(candPng), ANCHORED]), config: { temperature: 0, responseMimeType: "application/json", responseSchema: SCORE_SCHEMA, thinkingConfig: { thinkingBudget: 0 } } }),
);

await timeit(`generator (Flash, 3 img, thinkingBudget=2048)`, () =>
  ai.models.generateContent({ model: gen, contents: createUserContent([img(target), img(bestPng), img(candPng), "Recreate target as faithful SVG. Output only SVG."]), config: { temperature: 0.5, maxOutputTokens: 32768, thinkingConfig: { thinkingBudget: 2048 } } }),
);

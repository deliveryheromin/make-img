import sharp from "sharp";
import { z } from "zod";
import { getConfig } from "@/lib/config";
import { normalizeToSquare } from "@/lib/render/normalize";
import { rasterize } from "@/lib/render/rasterize";
import { pixelSimilarity } from "@/lib/metric/pixel";
import { generateSvg } from "@/lib/gemini/generator";
import { evaluate } from "@/lib/gemini/evaluator";
import { analyzeImage } from "@/lib/gemini/analyzer";
import { runLoop } from "@/lib/loop/orchestrator";
import { sseEncode } from "@/lib/util/sse";
import type { GeminiPort, LoopConfig, LoopEvent, RenderPort } from "@/lib/loop/types";

// 네이티브 모듈(sharp/resvg)·스트리밍을 위해 Node 런타임 고정.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Vercel 배포 시 함수 시간 상한(로컬 Node 서버에는 영향 없음).
export const maxDuration = 300;

const ALLOWED_FORMATS = new Set(["png", "jpeg", "webp"]);

const BodySchema = z.object({
  imageBase64: z.string().min(1),
  mimeType: z.string().optional(),
  targetScore: z.number().int().min(1).max(100).optional(),
  maxIterations: z.number().int().min(1).optional(),
});

function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

/** `data:...;base64,` 접두를 떼고 순수 base64 만 남긴다. */
function stripDataUrl(s: string): string {
  const comma = s.indexOf(",");
  return s.startsWith("data:") && comma !== -1 ? s.slice(comma + 1) : s;
}

export async function POST(request: Request): Promise<Response> {
  // 0) 설정 로드/검증 (env 누락이면 명확한 에러).
  let cfgEnv: ReturnType<typeof getConfig>;
  try {
    cfgEnv = getConfig();
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : "서버 설정 오류", 500);
  }

  // 1) 본문 파싱/검증.
  let body: z.infer<typeof BodySchema>;
  try {
    body = BodySchema.parse(await request.json());
  } catch {
    return jsonError("잘못된 요청 본문입니다.", 400);
  }

  if (body.mimeType && /heic|heif/i.test(body.mimeType)) {
    return jsonError("HEIC/HEIF 형식은 지원하지 않습니다. PNG·JPG·WebP 로 변환해 주세요.", 415);
  }

  // 2) 업로드 디코드 + 용량/형식 검증.
  let inputBuf: Buffer;
  try {
    inputBuf = Buffer.from(stripDataUrl(body.imageBase64), "base64");
  } catch {
    return jsonError("이미지 디코딩에 실패했습니다.", 400);
  }
  if (inputBuf.length === 0) return jsonError("빈 이미지입니다.", 400);
  if (inputBuf.length > cfgEnv.maxUploadBytes) {
    const mb = (cfgEnv.maxUploadBytes / (1024 * 1024)).toFixed(0);
    return jsonError(`이미지가 너무 큽니다. 최대 ${mb}MB 까지 허용됩니다.`, 413);
  }

  let targetPng: Buffer;
  try {
    const meta = await sharp(inputBuf, { failOn: "none" }).metadata();
    if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) {
      return jsonError(
        `지원하지 않는 이미지 형식입니다(${meta.format ?? "unknown"}). PNG·JPG·WebP 만 허용됩니다.`,
        415,
      );
    }
    targetPng = await normalizeToSquare(inputBuf, cfgEnv.renderSize);
  } catch {
    return jsonError("이미지를 처리할 수 없습니다(손상되었거나 지원하지 않는 형식).", 400);
  }

  // 3) 루프 설정 확정(UI 값 우선, env DEFAULT/HARD_CAP fallback·clamp).
  const targetScore = Math.max(1, Math.min(100, body.targetScore ?? cfgEnv.defaultTargetScore));
  const maxIterations = Math.max(
    1,
    Math.min(cfgEnv.maxIterationsHardCap, body.maxIterations ?? cfgEnv.defaultMaxIterations),
  );
  const cfg: LoopConfig = {
    targetScore,
    maxIterations,
    plateauPatience: cfgEnv.plateauPatience,
    loopMaxDurationMs: cfgEnv.loopMaxDurationMs,
    renderSize: cfgEnv.renderSize,
    generatorModel: cfgEnv.generatorModel,
    evaluatorModel: cfgEnv.evaluatorModel,
  };

  // 4) 포트 바인딩(요청 signal 로 LLM 호출까지 abort 전파).
  const signal = request.signal;
  const gemini: GeminiPort = {
    analyze: (png) => analyzeImage(png, signal),
    generator: (input) => generateSvg(input, signal),
    evaluator: (input) => evaluate(input, signal),
  };
  const render: RenderPort = {
    rasterize: (svg) => rasterize(svg, cfg.renderSize),
    pixelSimilarity: (a, b) => pixelSimilarity(a, b, cfgEnv.pixelCompareSize),
  };

  // 5) SSE 스트림으로 루프 실행.
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (e: LoopEvent) => {
        try {
          controller.enqueue(encoder.encode(sseEncode(e)));
        } catch {
          // 스트림이 이미 닫혔으면(클라이언트 disconnect) 무시.
        }
      };
      try {
        await runLoop({ targetPng, cfg, gemini, render, emit, signal });
      } catch (err) {
        emit({ type: "error", message: err instanceof Error ? err.message : String(err) });
      } finally {
        try {
          controller.close();
        } catch {
          // 이미 닫혔으면 무시.
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // nginx 등 프록시 버퍼링 비활성화.
      "X-Accel-Buffering": "no",
    },
  });
}

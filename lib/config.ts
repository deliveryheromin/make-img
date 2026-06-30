/**
 * 서버 전용 설정 로더 / 검증기.
 *
 * 모든 서버 비밀(API 키)·모델명·튜너블은 **오직 이 파일에서만** 환경변수를 읽는다.
 * 클라이언트 번들에 노출되지 않도록 `NEXT_PUBLIC_` 접두사는 절대 사용하지 않는다.
 */

import "server-only";

export interface ServerConfig {
  geminiApiKey: string;
  generatorModel: string;
  evaluatorModel: string;

  defaultTargetScore: number;
  defaultMaxIterations: number;
  maxIterationsHardCap: number;
  plateauPatience: number;
  loopMaxDurationMs: number;

  renderSize: number;
  pixelCompareSize: number;

  geminiMaxRetries: number;
  geminiTimeoutMs: number;

  maxUploadBytes: number;
}

/** 정수 env 파싱. 미설정·비정상 값이면 fallback. */
function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

let cached: ServerConfig | null = null;

/**
 * 설정을 로드·검증해 반환. 필수 env 누락 시 명확한 에러를 던진다.
 * 결과는 프로세스 수명 동안 캐시한다.
 */
export function getConfig(): ServerConfig {
  if (cached) return cached;

  const missing: string[] = [];
  const geminiApiKey = process.env.GEMINI_API_KEY ?? "";
  const generatorModel = process.env.GEMINI_GENERATOR_MODEL ?? "";
  const evaluatorModel = process.env.GEMINI_EVALUATOR_MODEL ?? "";

  if (!geminiApiKey.trim()) missing.push("GEMINI_API_KEY");
  if (!generatorModel.trim()) missing.push("GEMINI_GENERATOR_MODEL");
  if (!evaluatorModel.trim()) missing.push("GEMINI_EVALUATOR_MODEL");

  if (missing.length > 0) {
    throw new Error(
      `필수 환경변수가 설정되지 않았습니다: ${missing.join(", ")}. ` +
        `.env.example 을 참고해 .env.local 을 작성하세요.`,
    );
  }

  cached = {
    geminiApiKey,
    generatorModel,
    evaluatorModel,

    defaultTargetScore: intEnv("DEFAULT_TARGET_SCORE", 88),
    defaultMaxIterations: intEnv("DEFAULT_MAX_ITERATIONS", 8),
    maxIterationsHardCap: intEnv("MAX_ITERATIONS_HARD_CAP", 20),
    plateauPatience: intEnv("PLATEAU_PATIENCE", 3),
    // 느린 Pro 평가 등으로 짧으면 타임아웃이 나기 쉬워 여유 있게 둔다.
    loopMaxDurationMs: intEnv("LOOP_MAX_DURATION_MS", 480_000),

    // 디테일 여유를 위해 512(기존 320). 후보 렌더가 커지지만 로컬에선 무방.
    renderSize: intEnv("RENDER_SIZE", 512),
    pixelCompareSize: intEnv("PIXEL_COMPARE_SIZE", 96),

    geminiMaxRetries: intEnv("GEMINI_MAX_RETRIES", 3),
    geminiTimeoutMs: intEnv("GEMINI_TIMEOUT_MS", 60_000),

    maxUploadBytes: intEnv("MAX_UPLOAD_BYTES", 8 * 1024 * 1024),
  };

  return cached;
}

import "server-only";
import {
  GoogleGenAI,
  createUserContent,
  type GenerateContentConfig,
  type PartUnion,
} from "@google/genai";
import { getConfig } from "@/lib/config";

let client: GoogleGenAI | null = null;

/** GoogleGenAI 싱글턴(env 의 API 키로 1회 초기화). 내부 전용. */
function getGenAI(): GoogleGenAI {
  if (!client) {
    client = new GoogleGenAI({ apiKey: getConfig().geminiApiKey });
  }
  return client;
}

export interface CallParams {
  model: string;
  /** 문자열은 text part, 그 외는 Part 로 그대로 전달(예: inlineData 이미지). */
  parts: PartUnion[];
  systemInstruction?: string;
  responseMimeType?: string;
  responseSchema?: GenerateContentConfig["responseSchema"];
  temperature?: number;
  maxOutputTokens?: number;
  /** thinking 예산(토큰). 0=비활성, -1=자동. 미지정 시 모델 기본값. */
  thinkingBudget?: number;
  /** 외부(요청) abort 신호. */
  signal?: AbortSignal;
}

function backoffMs(attempt: number): number {
  const base = Math.min(8000, 500 * 2 ** attempt);
  return base + Math.floor(Math.random() * 250);
}

/** 에러에서 HTTP status 추정(SDK ApiError.status 또는 메시지 파싱). */
function statusOf(err: unknown): number | undefined {
  if (err && typeof err === "object") {
    const s = (err as { status?: unknown; code?: unknown }).status ??
      (err as { code?: unknown }).code;
    if (typeof s === "number") return s;
    const msg = String((err as { message?: unknown }).message ?? "");
    const m = msg.match(/\b(4\d\d|5\d\d)\b/);
    if (m) return Number(m[1]);
  }
  return undefined;
}

/** 429 / 5xx / per-call 타임아웃 / 미상 네트워크 오류는 재시도 대상. */
function isRetryable(err: unknown): boolean {
  const name = (err as { name?: string } | undefined)?.name;
  if (name === "TimeoutError") return true;
  const s = statusOf(err);
  if (s === 429) return true;
  if (s !== undefined && s >= 500 && s <= 599) return true;
  // status 를 못 알아냈고 외부 abort 도 아니면(=상위에서 걸러짐) 일시적 네트워크로 보고 재시도.
  if (s === undefined && name !== "AbortError") return true;
  return false;
}

/** Gemini 의 장황한 JSON 에러를 사람이 읽을 메시지로 정제. */
function cleanError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const j = JSON.parse(raw) as { error?: { message?: unknown } };
    const msg = j?.error?.message;
    if (typeof msg === "string" && msg.trim()) return new Error(msg);
  } catch {
    // JSON 아님 — 원문 사용.
  }
  return err instanceof Error ? err : new Error(raw);
}

/** abort 가능한 sleep. */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const abortErr = () => new DOMException("aborted", "AbortError");
    if (signal?.aborted) return reject(abortErr());
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(abortErr());
      },
      { once: true },
    );
  });
}

/**
 * generateContent 를 per-call 타임아웃 + 지수 백오프 재시도로 감싼 호출.
 * 외부 signal 이 abort 되면 즉시 중단(재시도 안 함). 반환은 응답 텍스트.
 */
export async function generateContentWithRetry(p: CallParams): Promise<string> {
  const { geminiMaxRetries, geminiTimeoutMs } = getConfig();
  const ai = getGenAI();
  const contents = createUserContent(p.parts);

  for (let attempt = 0; attempt <= geminiMaxRetries; attempt++) {
    if (p.signal?.aborted) throw new DOMException("aborted", "AbortError");

    // per-call 타임아웃과 외부 signal 을 합성. 타임아웃은 TimeoutError 로 abort.
    const timeout = AbortSignal.timeout(geminiTimeoutMs);
    const abortSignal = p.signal
      ? AbortSignal.any([p.signal, timeout])
      : timeout;

    const config: GenerateContentConfig = { abortSignal };
    if (p.systemInstruction) config.systemInstruction = p.systemInstruction;
    if (typeof p.temperature === "number") config.temperature = p.temperature;
    if (p.maxOutputTokens) config.maxOutputTokens = p.maxOutputTokens;
    if (typeof p.thinkingBudget === "number") {
      config.thinkingConfig = { thinkingBudget: p.thinkingBudget };
    }
    if (p.responseMimeType) config.responseMimeType = p.responseMimeType;
    if (p.responseSchema) config.responseSchema = p.responseSchema;

    try {
      const res = await ai.models.generateContent({
        model: p.model,
        contents,
        config,
      });
      return res.text ?? "";
    } catch (err) {
      // 외부(요청) abort → 재시도 없이 abort 로 전파(사용자/클라이언트 중단).
      if (p.signal?.aborted) throw new DOMException("aborted", "AbortError");

      // 외부 abort 가 아닌데 AbortError = per-call 타임아웃(AbortSignal.timeout).
      // SDK 는 타임아웃도 name="AbortError" 로 던지므로, 사용자 abort 와 반드시 구분해야 한다.
      // (구분 안 하면 타임아웃이 done(aborted)="중단됨" 으로 오표시된다.)
      // 타임아웃은 재시도 대상이고, 소진되면 abort 가 아닌 명확한 Error 로 던져
      // 상위가 error 이벤트로 표시하고 루프를 계속하게 한다.
      const isTimeout = (err as { name?: string })?.name === "AbortError";
      const retryable = isTimeout || isRetryable(err);
      if (attempt === geminiMaxRetries || !retryable) {
        if (isTimeout) {
          throw new Error(
            `Gemini 응답 타임아웃(${geminiTimeoutMs}ms 초과). 모델이 느리거나 thinking 이 과도할 수 있습니다.`,
          );
        }
        throw cleanError(err);
      }
      await delay(backoffMs(attempt), p.signal);
    }
  }
  // 도달 불가(루프에서 return/throw).
  throw new Error("generateContentWithRetry: unreachable");
}

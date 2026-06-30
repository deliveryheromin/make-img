import type { LoopEvent } from "@/lib/loop/types";

export interface StartRunBody {
  imageBase64: string;
  mimeType: string;
  targetScore: number;
  maxIterations: number;
}

/** File → 순수 base64 문자열(브라우저). */
export async function fileToBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * POST /api/loop 로 스트리밍 요청을 보내고 SSE 프레임을 파싱해 onEvent 로 흘려보낸다.
 * 비-OK 응답이면 본문의 {error} 를 던진다. AbortController.signal 로 중단.
 */
export async function startRun(
  body: StartRunBody,
  onEvent: (e: LoopEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch("/api/loop", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    let message = `요청 실패 (HTTP ${res.status})`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) message = j.error;
    } catch {
      // 본문 없음 — 기본 메시지 사용.
    }
    throw new Error(message);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });

    let idx: number;
    while ((idx = buf.indexOf("\n\n")) !== -1) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const data = frame
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      try {
        onEvent(JSON.parse(data) as LoopEvent);
      } catch {
        // 깨진 프레임은 무시.
      }
    }
  }
}

import type { LoopEvent } from "@/lib/loop/types";

/** LoopEvent 를 SSE `data:` 한 줄 JSON 프레임으로 인코딩. */
export function sseEncode(event: LoopEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

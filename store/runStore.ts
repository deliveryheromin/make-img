"use client";

import { create } from "zustand";
import type {
  DoneReason,
  LoopEvent,
  Phase,
  ResolvedConfig,
} from "@/lib/loop/types";
import { fileToBase64, startRun } from "@/lib/client/stream";

export type RunStatus = "idle" | "running" | "done" | "error";

/** 차트 한 점(반복 n 기준). */
export interface ChartPoint {
  n: number;
  /** evaluator 점수(출렁임). */
  perceptual: number | null;
  /** 기계 픽셀 유사도. */
  pixel: number | null;
  /** 그 시점까지의 monotonic best. */
  best: number | null;
}

export interface FeedbackEntry {
  n: number;
  score: number;
  /** 같은 호출에서 매긴 best 점수(비교 기준). 최초/스킵/실패 시 null. */
  baseScore: number | null;
  issues: string[];
  improved: boolean;
}

export interface BestView {
  n: number;
  score: number;
  pixel: number;
  /** base64 (no data: prefix) */
  renderPng: string;
}

export interface LatestView {
  n: number;
  svg: string;
  renderPng: string;
  pixel: number;
}

/** 한 반복의 후보 스냅샷(이미지 + 점수). 갤러리에서 점수순 정렬에 사용. */
export interface IterationShot {
  n: number;
  /** base64 (no data: prefix) */
  renderPng: string;
  pixel: number;
  /** evaluator 절대점수. candidate 시점엔 null, evaluated 시점에 채워짐. */
  score: number | null;
  /** 그 반복에서 best 가 갱신됐는지. */
  improved: boolean;
}


interface RunState {
  status: RunStatus;
  config: ResolvedConfig | null;
  phase: { n: number; phase: Phase } | null;
  doneReason: DoneReason | null;
  error: string | null;

  /** 타겟 의미 분석(AI가 무엇으로 파악했는지). */
  analysis: string | null;

  /** 업로드 미리보기(data URL, 클라이언트 표시용). */
  targetPreview: string | null;
  best: BestView | null;
  latest: LatestView | null;
  bestSoFar: number | null;

  chart: ChartPoint[];
  feedback: FeedbackEntry[];

  /** 현재 실행의 반복별 후보 이미지 + 점수(점수순 갤러리용). */
  shots: IterationShot[];

  // 컨트롤 입력값.
  targetScore: number;
  maxIterations: number;

  // 내부 abort 핸들.
  _abort: AbortController | null;

  setTargetScore: (n: number) => void;
  setMaxIterations: (n: number) => void;
  start: (file: File) => Promise<void>;
  abort: () => void;
}

const initial = {
  status: "idle" as RunStatus,
  config: null,
  phase: null,
  doneReason: null,
  error: null,
  analysis: null,
  best: null,
  latest: null,
  bestSoFar: null,
  chart: [] as ChartPoint[],
  feedback: [] as FeedbackEntry[],
  shots: [] as IterationShot[],
};

export const useRunStore = create<RunState>((set, get) => ({
  ...initial,
  targetPreview: null,
  targetScore: 88,
  maxIterations: 8,
  _abort: null,

  setTargetScore: (n) => set({ targetScore: Math.max(1, Math.min(100, n)) }),
  setMaxIterations: (n) => set({ maxIterations: Math.max(1, n) }),

  abort: () => {
    get()._abort?.abort();
  },

  start: async (file: File) => {
    // 새 실행 준비(이전 차트/피드백 초기화, 미리보기는 유지·갱신).
    const base64 = await fileToBase64(file);
    const preview = `data:${file.type};base64,${base64}`;
    const controller = new AbortController();
    set({
      ...initial,
      targetPreview: preview,
      status: "running",
      _abort: controller,
    });

    const { targetScore, maxIterations } = get();

    try {
      await startRun(
        { imageBase64: base64, mimeType: file.type, targetScore, maxIterations },
        (e) => handleEvent(set, get, e),
        controller.signal,
      );
      // 스트림이 done 이벤트 없이 끝난 경우 보정.
      if (get().status === "running") set({ status: "done" });
    } catch (err) {
      // fetch abort 는 정상 중단으로 간주.
      if (controller.signal.aborted) {
        set({ status: "done", doneReason: get().doneReason ?? "aborted" });
      } else {
        set({
          status: "error",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      set({ _abort: null, phase: null });
    }
  },
}));

/** LoopEvent → 스토어 상태 매핑. */
function handleEvent(
  set: (partial: Partial<RunState>) => void,
  get: () => RunState,
  e: LoopEvent,
): void {
  switch (e.type) {
    case "start":
      set({ config: e.config, status: "running" });
      break;

    case "analysis":
      set({ analysis: e.text });
      break;

    case "phase":
      set({ phase: { n: e.n, phase: e.phase } });
      break;

    case "candidate": {
      const chart = upsertPoint(get().chart, e.n, {
        pixel: e.pixel,
        best: get().bestSoFar,
      });
      // 반복별 후보 이미지 보관(점수는 evaluated 시점에 채움).
      const shots = [
        ...get().shots,
        { n: e.n, renderPng: e.renderPng, pixel: e.pixel, score: null, improved: false },
      ];
      set({
        chart,
        shots,
        latest: { n: e.n, svg: e.svg, renderPng: e.renderPng, pixel: e.pixel },
      });
      break;
    }

    case "evaluated": {
      // perceptual = 후보 절대점수(출렁임). best 라인은 best 이벤트가 주도하므로
      // 여기선 현재 bestSoFar 를 유지(미개선 반복은 평평하게).
      const chart = upsertPoint(get().chart, e.n, {
        perceptual: e.score,
        best: get().bestSoFar,
      });
      const feedback = [
        ...get().feedback,
        {
          n: e.n,
          score: e.score,
          baseScore: e.baseScore,
          issues: e.issues,
          improved: e.improved,
        },
      ];
      // 해당 반복 shot 에 점수/개선여부 기록.
      const shots = get().shots.map((sh) =>
        sh.n === e.n ? { ...sh, score: e.score, improved: e.improved } : sh,
      );
      set({ chart, feedback, shots });
      break;
    }

    case "best": {
      // best 이벤트 점수는 orchestrator 에서 단조 비감소(max)로 보장됨.
      const chart = upsertPoint(get().chart, e.n, { best: e.score });
      set({
        chart,
        best: { n: e.n, score: e.score, pixel: e.pixel, renderPng: e.renderPng },
        bestSoFar: e.score,
      });
      break;
    }

    case "skip":
      // 피드백 로그에 스킵도 흔적으로 남긴다(정직한 궤적).
      set({
        feedback: [
          ...get().feedback,
          { n: e.n, score: -1, baseScore: null, issues: [e.reason], improved: false },
        ],
      });
      break;

    case "done":
      set({ status: "done", doneReason: e.reason, phase: null });
      break;

    case "error":
      set({ status: "error", error: e.message, phase: null });
      break;
  }
}

/** 차트에서 n 번 점을 갱신하거나 없으면 추가. */
function upsertPoint(
  chart: ChartPoint[],
  n: number,
  patch: Partial<Omit<ChartPoint, "n">>,
): ChartPoint[] {
  const idx = chart.findIndex((p) => p.n === n);
  if (idx === -1) {
    return [
      ...chart,
      { n, perceptual: null, pixel: null, best: null, ...patch },
    ];
  }
  const next = chart.slice();
  next[idx] = { ...next[idx], ...patch };
  return next;
}

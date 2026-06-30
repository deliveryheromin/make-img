import { test } from "node:test";
import assert from "node:assert/strict";
import { runLoop } from "@/lib/loop/orchestrator";
import type {
  EvalVerdict,
  EvaluatorInput,
  GeminiPort,
  GeneratorInput,
  LoopConfig,
  LoopEvent,
  RenderPort,
} from "@/lib/loop/types";

/** 기본 설정 — 각 테스트에서 override. */
function cfg(over: Partial<LoopConfig> = {}): LoopConfig {
  return {
    targetScore: 100,
    maxIterations: 10,
    plateauPatience: 99,
    loopMaxDurationMs: 1_000_000,
    renderSize: 320,
    generatorModel: "gen",
    evaluatorModel: "eval",
    ...over,
  };
}

/** svg 문자열을 그대로 buffer 로 담는 mock 렌더. pixel 은 결정적 함수. */
function mockRender(): RenderPort {
  return {
    rasterize: (svg: string) => Buffer.from(svg, "utf8"),
    pixelSimilarity: async (_a: Buffer, b: Buffer) => b.length % 100,
  };
}

/** 한 evaluator 호출이 돌려줄 후보 점수(null=파싱 실패 시뮬레이션). */
type Score = number | null;

/**
 * 점수 시퀀스로 구동되는 mock Gemini.
 * generator 는 호출 순서대로 `<svg id="iterK">…</svg>` 를 반환하고 입력(base)을 기록한다.
 * evaluator 는 다음 점수를 반환. 채택 판정(score>base.score)은 orchestrator 가 한다.
 */
function mockGemini(scores: Score[]) {
  const generatorInputs: GeneratorInput[] = [];
  let genCall = 0;
  let evalCall = 0;
  const port: GeminiPort = {
    async analyze(): Promise<string | null> {
      return "mock analysis";
    },
    async generator(input: GeneratorInput): Promise<string> {
      generatorInputs.push(input);
      const k = genCall++;
      return `noise <svg id="iter${k}"><rect/></svg> trailing`;
    },
    async evaluator(_input: EvaluatorInput): Promise<EvalVerdict | null> {
      const s = scores[evalCall++];
      if (s == null) return null;
      return { score: s, issues: [`issue ${s}`] };
    },
  };
  return { port, generatorInputs };
}

function collect(): { emit: (e: LoopEvent) => void; events: LoopEvent[] } {
  const events: LoopEvent[] = [];
  return { emit: (e) => events.push(e), events };
}

test("best 점수는 단조 비감소 (reject-worse 회귀 방지)", async () => {
  // 채택 = score > 유지 베스트. 50 채택, 30 거부, 70 채택, 60 거부, 90 채택.
  const { port, generatorInputs } = mockGemini([50, 30, 70, 60, 90]);
  const { emit, events } = collect();
  await runLoop({
    targetPng: Buffer.from("target"),
    cfg: cfg({ maxIterations: 5 }),
    gemini: port,
    render: mockRender(),
    emit,
  });

  const bestScores = events.filter((e) => e.type === "best").map((e) => e.score);
  assert.deepEqual(bestScores, [50, 70, 90]);
  for (let i = 1; i < bestScores.length; i++) {
    assert.ok(bestScores[i] >= bestScores[i - 1]);
  }

  const done = events.at(-1);
  assert.equal(done?.type, "done");
  if (done?.type === "done") {
    assert.equal(done.reason, "maxIter");
    assert.equal(done.best?.score, 90);
  }

  // reject-worse: iter3 생성 입력의 base 는 여전히 50점 svg(iter0).
  assert.match(generatorInputs[2].base!.svg, /id="iter0"/);
  // iter5 생성 입력의 base 는 70점 svg(iter2).
  assert.match(generatorInputs[4].base!.svg, /id="iter2"/);
});

test("타겟 분석 결과가 generator 입력에 전달됨", async () => {
  const { port, generatorInputs } = mockGemini([50]);
  const { emit, events } = collect();
  await runLoop({
    targetPng: Buffer.from("t"),
    cfg: cfg({ maxIterations: 1 }),
    gemini: port,
    render: mockRender(),
    emit,
  });
  // 분석 이벤트 방출 + 모든 generator 입력에 analysis 전달.
  assert.ok(events.some((e) => e.type === "analysis"));
  assert.equal(generatorInputs[0].analysis, "mock analysis");
});

test("폐기된 후보의 평가가 다음 생성 입력(lastRejected)에 전달됨", async () => {
  // iter1 채택(70), iter2 폐기(50) → iter3 생성 입력에 폐기 후보(50점) 전달.
  const { port, generatorInputs } = mockGemini([70, 50, 60]);
  const { emit } = collect();
  await runLoop({
    targetPng: Buffer.from("t"),
    cfg: cfg({ maxIterations: 3 }),
    gemini: port,
    render: mockRender(),
    emit,
  });
  // iter2 생성 시점엔 직전이 채택(iter1)이라 lastRejected 없음.
  assert.equal(generatorInputs[1].lastRejected, null);
  // iter3 생성 시점엔 iter2(50점)가 폐기됐으므로 그 평가가 전달됨.
  assert.equal(generatorInputs[2].lastRejected?.score, 50);
  assert.equal(generatorInputs[2].base?.score, 70);
});

test("유지 베스트보다 높은 후보는 채택 (베스트 재채점으로 잘못 폐기되지 않음)", async () => {
  // 회귀 방지: 유지 베스트 66, 후보 72 → 72>66 이므로 반드시 채택.
  const { port } = mockGemini([66, 72]);
  const { emit, events } = collect();
  await runLoop({
    targetPng: Buffer.from("t"),
    cfg: cfg({ maxIterations: 2 }),
    gemini: port,
    render: mockRender(),
    emit,
  });
  const evaluated = events.filter((e) => e.type === "evaluated");
  assert.equal(evaluated[1].score, 72);
  assert.equal(evaluated[1].baseScore, 66); // 비교 기준 = 유지 베스트(안정).
  assert.equal(evaluated[1].improved, true); // 폐기되지 않음.

  const done = events.at(-1);
  if (done?.type === "done") assert.equal(done.best?.score, 72);
});

test("동점/낮은 후보는 폐기, 베스트 점수 유지", async () => {
  const { port } = mockGemini([70, 70, 65]);
  const { emit, events } = collect();
  await runLoop({
    targetPng: Buffer.from("t"),
    cfg: cfg({ maxIterations: 3 }),
    gemini: port,
    render: mockRender(),
    emit,
  });
  const bestScores = events.filter((e) => e.type === "best").map((e) => e.score);
  assert.deepEqual(bestScores, [70]); // 동점(70)·낮음(65) 모두 폐기 → 베스트 70 유지.
  const done = events.at(-1);
  if (done?.type === "done") assert.equal(done.best?.score, 70);
});

test("목표 점수 도달 시 done(target)", async () => {
  const { port } = mockGemini([60, 90]);
  const { emit, events } = collect();
  await runLoop({
    targetPng: Buffer.from("t"),
    cfg: cfg({ targetScore: 85, maxIterations: 10 }),
    gemini: port,
    render: mockRender(),
    emit,
  });
  const done = events.at(-1);
  assert.equal(done?.type, "done");
  if (done?.type === "done") {
    assert.equal(done.reason, "target");
    assert.equal(done.best?.score, 90);
  }
});

test("연속 미개선 시 done(plateau)", async () => {
  const { port } = mockGemini([70, 65, 64, 63]);
  const { emit, events } = collect();
  await runLoop({
    targetPng: Buffer.from("t"),
    cfg: cfg({ plateauPatience: 3, maxIterations: 20 }),
    gemini: port,
    render: mockRender(),
    emit,
  });
  const done = events.at(-1);
  assert.equal(done?.type, "done");
  if (done?.type === "done") {
    assert.equal(done.reason, "plateau");
    assert.equal(done.best?.score, 70);
  }
});

test("시작 전 abort 면 done(aborted)", async () => {
  const ac = new AbortController();
  ac.abort();
  const { port } = mockGemini([50]);
  const { emit, events } = collect();
  await runLoop({
    targetPng: Buffer.from("t"),
    cfg: cfg(),
    gemini: port,
    render: mockRender(),
    emit,
    signal: ac.signal,
  });
  const done = events.at(-1);
  assert.equal(done?.type, "done");
  if (done?.type === "done") assert.equal(done.reason, "aborted");
});

test("generator 가 AbortError 던지면 done(aborted)", async () => {
  const ac = new AbortController();
  const port: GeminiPort = {
    async analyze(): Promise<string | null> {
      return null;
    },
    async generator(): Promise<string> {
      ac.abort();
      throw new DOMException("aborted", "AbortError");
    },
    async evaluator(): Promise<EvalVerdict | null> {
      return { score: 1, issues: [] };
    },
  };
  const { emit, events } = collect();
  await runLoop({
    targetPng: Buffer.from("t"),
    cfg: cfg(),
    gemini: port,
    render: mockRender(),
    emit,
    signal: ac.signal,
  });
  const done = events.at(-1);
  assert.equal(done?.type, "done");
  if (done?.type === "done") assert.equal(done.reason, "aborted");
});

test("시간 초과 시 done(timeout)", async () => {
  const ts = [0, 5_000_000];
  let i = 0;
  const now = () => ts[Math.min(i++, ts.length - 1)];
  const { port } = mockGemini([50]);
  const { emit, events } = collect();
  await runLoop({
    targetPng: Buffer.from("t"),
    cfg: cfg({ loopMaxDurationMs: 1000 }),
    gemini: port,
    render: mockRender(),
    emit,
    now,
  });
  const done = events.at(-1);
  assert.equal(done?.type, "done");
  if (done?.type === "done") assert.equal(done.reason, "timeout");
});

test("evaluator null → 1회 재시도 후 점수 캐리(최초 반복은 absolute 로 accept)", async () => {
  const { port } = mockGemini([null, null, 80]);
  const { emit, events } = collect();
  await runLoop({
    targetPng: Buffer.from("t"),
    cfg: cfg({ maxIterations: 2 }),
    gemini: port,
    render: mockRender(),
    emit,
  });
  const evaluated = events.filter((e) => e.type === "evaluated");
  assert.equal(evaluated[0].score, 0);
  assert.equal(evaluated[1].score, 80);
});

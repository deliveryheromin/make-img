"use client";

import { useRunStore } from "@/store/runStore";
import { Controls } from "@/components/Controls";
import { Stage } from "@/components/Stage";
import { Metric } from "@/components/Metric";
import { ConvergenceChart } from "@/components/ConvergenceChart";
import { IterationGallery } from "@/components/IterationGallery";
import { FeedbackLog } from "@/components/FeedbackLog";

export default function Page() {
  const error = useRunStore((s) => s.error);

  return (
    <main className="app">
      <header className="app-header">
        <h1>Image → SVG Evaluator-Optimizer Loop</h1>
        <p>
          타겟 이미지를 SVG 벡터 아트로 재현 → 채점 → 피드백 → 재생성하며{" "}
          <strong>best-so-far</strong> 로 스스로 수렴하는 서버 주도 루프.
        </p>
      </header>

      <Controls />

      {error && <div className="error-box">⚠ {error}</div>}

      <div className="grid">
        <Stage />
        <Metric />
        <div className="full">
          <ConvergenceChart />
        </div>
        <div className="full">
          <IterationGallery />
        </div>
        <div className="full">
          <FeedbackLog />
        </div>
      </div>
    </main>
  );
}

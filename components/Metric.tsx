"use client";

import { useRunStore } from "@/store/runStore";

function fmt(n: number | null | undefined): string {
  return typeof n === "number" ? n.toFixed(n % 1 === 0 ? 0 : 1) : "—";
}

export function Metric() {
  const best = useRunStore((s) => s.best);
  const latest = useRunStore((s) => s.latest);
  const feedback = useRunStore((s) => s.feedback);

  // 최신 perceptual = 마지막 evaluated 항목(스킵 -1 제외).
  const latestPerceptual = [...feedback]
    .reverse()
    .find((f) => f.score >= 0)?.score;

  return (
    <div className="panel">
      <h2>Metrics</h2>
      <div className="metric-grid">
        <div className="metric">
          <div className="label">Best Perceptual</div>
          <div className="value good">{fmt(best?.score)}</div>
        </div>
        <div className="metric">
          <div className="label">Best Pixel</div>
          <div className="value">{fmt(best?.pixel)}</div>
        </div>
        <div className="metric">
          <div className="label">Latest 점수 / Pixel</div>
          <div className="value">
            {fmt(latestPerceptual)} / {fmt(latest?.pixel)}
          </div>
        </div>
      </div>
    </div>
  );
}

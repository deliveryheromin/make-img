"use client";

import { useRunStore } from "@/store/runStore";
import type { Phase } from "@/lib/loop/types";

const PHASE_LABEL: Record<Phase, string> = {
  analyzing: "이미지 분석 중",
  generating: "SVG 생성 중",
  rendering: "래스터화 중",
  evaluating: "채점 중",
};

export function Stage() {
  const targetPreview = useRunStore((s) => s.targetPreview);
  const best = useRunStore((s) => s.best);
  const phase = useRunStore((s) => s.phase);
  const analysis = useRunStore((s) => s.analysis);

  let phaseText = " ";
  if (phase) {
    phaseText =
      phase.phase === "analyzing"
        ? `${PHASE_LABEL[phase.phase]}…`
        : `반복 #${phase.n} · ${PHASE_LABEL[phase.phase]}…`;
  }

  return (
    <div className="panel">
      <h2>Stage — 타겟 vs 베스트</h2>
      <div className="stage-grid">
        <div>
          <div className="stage-img">
            {targetPreview ? (
              <img src={targetPreview} alt="target" />
            ) : (
              <span className="placeholder">타겟 미선택</span>
            )}
          </div>
          <div className="stage-caption">
            <span>타겟 (target)</span>
          </div>
        </div>

        <div>
          <div className="stage-img">
            {best ? (
              <img
                src={`data:image/png;base64,${best.renderPng}`}
                alt="best render"
              />
            ) : (
              <span className="placeholder">아직 결과 없음</span>
            )}
          </div>
          <div className="stage-caption">
            <span>베스트 (best)</span>
            {best && (
              <span>
                #{best.n} · {best.score}점
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="phase-line">{phaseText}</div>

      {analysis && (
        <details className="analysis" open>
          <summary>AI가 파악한 이미지</summary>
          <p>{analysis}</p>
        </details>
      )}
    </div>
  );
}

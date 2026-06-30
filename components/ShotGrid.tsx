"use client";

import type { IterationShot } from "@/store/runStore";

/** 점수 내림차순 정렬(미채점은 뒤로, 동점은 반복 번호 오름차순). */
function sortByScore(shots: IterationShot[]): IterationShot[] {
  return [...shots].sort((a, b) => {
    const sa = a.score ?? -1;
    const sb = b.score ?? -1;
    if (sb !== sa) return sb - sa;
    return a.n - b.n;
  });
}

/** 반복별 후보 이미지를 점수순으로 보여주는 그리드(현재 실행/히스토리 공용). */
export function ShotGrid({ shots }: { shots: IterationShot[] }) {
  if (shots.length === 0) {
    return <div className="placeholder">아직 반복 이미지가 없습니다.</div>;
  }
  const sorted = sortByScore(shots);
  const topScore = sorted[0].score;

  return (
    <div className="shot-grid">
      {sorted.map((s) => {
        const isTop = s.score != null && s.score === topScore;
        return (
          <div className={`shot${isTop ? " shot-top" : ""}`} key={s.n}>
            <div className="stage-img">
              <img src={`data:image/png;base64,${s.renderPng}`} alt={`반복 ${s.n}`} />
            </div>
            <div className="shot-meta">
              <span className="shot-score">{s.score != null ? `${s.score}점` : "—"}</span>
              <span className="hmuted">#{s.n}</span>
              {s.improved && <span className="tag improved">best 갱신</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

"use client";

import { useRunStore } from "@/store/runStore";

export function FeedbackLog() {
  const feedback = useRunStore((s) => s.feedback);

  return (
    <div className="panel">
      <h2>Feedback Log — 반복별 피드백</h2>
      {feedback.length === 0 ? (
        <div className="placeholder">아직 피드백이 없습니다.</div>
      ) : (
        <div className="feedback-list">
          {[...feedback].reverse().map((f, i) => {
            const isSkip = f.score < 0;
            // 폐기된 경우 같은 호출의 베스트 점수와 비교를 보여줘 "왜 폐기인지" 명확히.
            const showCompare = !isSkip && !f.improved && f.baseScore !== null;
            return (
              <div className="feedback-item" key={`${f.n}-${i}`}>
                <div className="feedback-head">
                  <strong>
                    반복 #{f.n}
                    {!isSkip &&
                      (showCompare
                        ? ` · 후보 ${f.score}점 vs 베스트 ${f.baseScore}점`
                        : ` · ${f.score}점`)}
                  </strong>
                  <span
                    className={`tag ${
                      isSkip ? "skip" : f.improved ? "improved" : "rejected"
                    }`}
                  >
                    {isSkip
                      ? "skip"
                      : f.improved
                        ? "best 갱신"
                        : "베스트보다 낮음·폐기"}
                  </span>
                </div>
                <ul>
                  {f.issues.map((issue, j) => (
                    <li key={j}>{issue}</li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

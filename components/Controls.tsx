"use client";

import { useRef, useState } from "react";
import { useRunStore } from "@/store/runStore";
import type { DoneReason } from "@/lib/loop/types";

const DONE_LABEL: Record<DoneReason, string> = {
  target: "목표 점수 도달",
  plateau: "개선 정체(plateau)",
  maxIter: "최대 반복 도달",
  timeout: "시간 초과",
  aborted: "중단됨",
};

export function Controls() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);

  const status = useRunStore((s) => s.status);
  const targetScore = useRunStore((s) => s.targetScore);
  const maxIterations = useRunStore((s) => s.maxIterations);
  const doneReason = useRunStore((s) => s.doneReason);
  const setTargetScore = useRunStore((s) => s.setTargetScore);
  const setMaxIterations = useRunStore((s) => s.setMaxIterations);
  const start = useRunStore((s) => s.start);
  const abort = useRunStore((s) => s.abort);

  const running = status === "running";

  return (
    <div className="controls">
      <div className="field">
        <label>타겟 이미지 (PNG·JPG·WebP, ≤8MB)</label>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          style={{ display: "none" }}
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <div className="file-drop" onClick={() => fileInputRef.current?.click()}>
          {file ? file.name : "클릭해서 이미지 선택"}
        </div>
      </div>

      <div className="field">
        <label>목표 점수: {targetScore}</label>
        <input
          type="range"
          min={1}
          max={100}
          value={targetScore}
          disabled={running}
          onChange={(e) => setTargetScore(Number(e.target.value))}
        />
      </div>

      <div className="field">
        <label>최대 반복</label>
        <input
          type="number"
          min={1}
          max={20}
          value={maxIterations}
          disabled={running}
          style={{ width: 80 }}
          onChange={(e) => setMaxIterations(Number(e.target.value))}
        />
      </div>

      {running ? (
        <button className="btn btn-danger" onClick={() => abort()}>
          중단
        </button>
      ) : (
        <button
          className="btn btn-primary"
          disabled={!file}
          onClick={() => file && start(file)}
        >
          {status === "idle" ? "시작" : "다시 실행"}
        </button>
      )}

      <span className={`status-badge`}>
        <span className={`dot ${status}`} />
        {status === "idle" && "대기"}
        {status === "running" && "실행 중"}
        {status === "done" && `완료 — ${doneReason ? DONE_LABEL[doneReason] : ""}`}
        {status === "error" && "오류"}
      </span>
    </div>
  );
}

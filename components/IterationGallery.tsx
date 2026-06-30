"use client";

import { useRunStore } from "@/store/runStore";
import { ShotGrid } from "./ShotGrid";

/** 현재 실행의 반복별 후보 이미지를 점수순으로 보여준다. */
export function IterationGallery() {
  const shots = useRunStore((s) => s.shots);

  return (
    <div className="panel">
      <h2>Iterations — 반복별 이미지 (점수 순, {shots.length})</h2>
      <ShotGrid shots={shots} />
    </div>
  );
}

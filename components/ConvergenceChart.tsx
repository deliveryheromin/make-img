"use client";

import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useRunStore } from "@/store/runStore";

export function ConvergenceChart() {
  const chart = useRunStore((s) => s.chart);
  const configTarget = useRunStore((s) => s.config?.targetScore);
  const inputTarget = useRunStore((s) => s.targetScore);
  const targetScore = configTarget ?? inputTarget;

  return (
    <div className="panel">
      <h2>Convergence — perceptual · pixel · best</h2>
      {chart.length === 0 ? (
        <div className="placeholder" style={{ padding: "48px 0", textAlign: "center" }}>
          실행을 시작하면 점수 궤적이 그려집니다.
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={300}>
          <LineChart data={chart} margin={{ top: 8, right: 16, bottom: 4, left: -16 }}>
            <CartesianGrid stroke="#283044" strokeDasharray="3 3" />
            <XAxis
              dataKey="n"
              stroke="#8b94a7"
              tick={{ fontSize: 12 }}
              label={{ value: "반복", position: "insideBottom", offset: -2, fill: "#8b94a7", fontSize: 11 }}
            />
            <YAxis domain={[0, 100]} stroke="#8b94a7" tick={{ fontSize: 12 }} />
            <Tooltip
              contentStyle={{
                background: "#141925",
                border: "1px solid #283044",
                borderRadius: 8,
                color: "#e6e9ef",
              }}
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <ReferenceLine
              y={targetScore}
              stroke="#fbbf24"
              strokeDasharray="4 4"
              label={{ value: `목표 ${targetScore}`, fill: "#fbbf24", fontSize: 11, position: "insideTopRight" }}
            />
            <Line
              type="monotone"
              dataKey="perceptual"
              name="perceptual"
              stroke="#6ea8fe"
              strokeWidth={2}
              dot={{ r: 2 }}
              connectNulls
            />
            <Line
              type="monotone"
              dataKey="pixel"
              name="pixel"
              stroke="#8b94a7"
              strokeWidth={1.5}
              dot={false}
              connectNulls
            />
            <Line
              type="stepAfter"
              dataKey="best"
              name="best (monotonic)"
              stroke="#4ade80"
              strokeWidth={2.5}
              dot={false}
              connectNulls
            />
          </LineChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}

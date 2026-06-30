import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Image → SVG Evaluator-Optimizer Loop",
  description:
    "타겟 이미지를 SVG 벡터 아트로 재현 → 채점 → 피드백 → 재생성하며 스스로 수렴하는 루프 데모",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}

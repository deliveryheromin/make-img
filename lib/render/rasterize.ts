import { Resvg } from "@resvg/resvg-js";
import { ensureSvgSize } from "@/lib/util/svg";

/**
 * SVG 문자열 → PNG buffer (정사각 size).
 *
 * - `ensureSvgSize` 로 루트 크기를 강제 주입한 뒤 resvg 로 래스터화한다.
 * - 배경을 흰색으로 깔아, 투명 영역이 있는 SVG 와 흰색으로 flatten 된 타겟의
 *   픽셀 비교가 공정하도록 맞춘다.
 * - 시스템 폰트 로딩은 비활성화(속도·결정성). 벡터 아트는 text 사용을 지양한다.
 */
export function rasterize(svg: string, size: number): Buffer {
  const sized = ensureSvgSize(svg, size);
  const resvg = new Resvg(sized, {
    fitTo: { mode: "width", value: size },
    background: "rgba(255,255,255,1)",
    font: { loadSystemFonts: false },
  });
  const png = resvg.render().asPng();
  return Buffer.from(png);
}

import sharp from "sharp";

/**
 * 입력 이미지(PNG/JPG/WebP)를 정사각 size 의 흰 배경 PNG 로 정규화.
 *
 * - `contain` + 흰색 패딩으로 원본 전체를 보존(크롭 없음) → 생성자가 전체 구도를 본다.
 * - EXIF 방향(`.rotate()`)을 자동 보정.
 * - alpha 를 흰색으로 flatten 해 SVG 렌더(흰 배경)와 비교 기준을 통일.
 */
export async function normalizeToSquare(input: Buffer, size: number): Promise<Buffer> {
  return sharp(input, { failOn: "none" })
    .rotate()
    .resize(size, size, {
      fit: "contain",
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    })
    .flatten({ background: "#ffffff" })
    .png()
    .toBuffer();
}

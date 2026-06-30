import sharp from "sharp";

/**
 * 두 PNG 의 픽셀 유사도(0–100). 기계적·결정적 메트릭.
 *
 * 방법: 둘 다 size×size RGB raw 로 추출 후 채널별 평균절대오차(MAD)를 구해
 * `100 * (1 - MAD/255)` 로 환산. 완전 동일=100, 정반대=0.
 *
 * 입력은 이미 정사각 정규화 PNG 라고 가정하지만, 안전하게 `fill` 로 size 에 맞춘다.
 */
export async function pixelSimilarity(
  a: Buffer,
  b: Buffer,
  size: number,
): Promise<number> {
  const [ra, rb] = await Promise.all([
    sharp(a).resize(size, size, { fit: "fill" }).removeAlpha().raw().toBuffer(),
    sharp(b).resize(size, size, { fit: "fill" }).removeAlpha().raw().toBuffer(),
  ]);

  const len = Math.min(ra.length, rb.length);
  if (len === 0) return 0;

  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += Math.abs(ra[i] - rb[i]);
  }
  const mad = sum / len; // 0..255
  const similarity = 100 * (1 - mad / 255);
  return Math.max(0, Math.min(100, similarity));
}

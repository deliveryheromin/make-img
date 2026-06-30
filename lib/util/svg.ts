/**
 * SVG 텍스트 후처리 유틸.
 * Generator 출력은 마크다운 펜스나 설명 텍스트가 섞일 수 있으므로
 * 첫 `<svg` ~ 마지막 `</svg>` 만 추출하고, 렌더 전 크기를 강제 주입한다.
 */

/** 첫 `<svg` 부터 마지막 `</svg>` 까지를 추출. 실패 시 null. */
export function extractSvg(text: string): string | null {
  if (!text) return null;
  const start = text.indexOf("<svg");
  if (start === -1) return null;
  const endTag = "</svg>";
  const end = text.lastIndexOf(endTag);
  if (end === -1 || end < start) return null;
  return text.slice(start, end + endTag.length).trim();
}

const QUOTED_ATTR = (name: string) =>
  new RegExp(`\\b${name}\\s*=\\s*("|')[^"']*\\1`, "i");

/**
 * 루트 `<svg>` 태그에 viewBox / width / height 를 size 기준으로 강제 주입.
 * 모델이 크기를 빠뜨리거나 다른 값을 줘도 항상 정사각 size 로 렌더되게 한다.
 */
export function ensureSvgSize(svg: string, size: number): string {
  const open = svg.match(/<svg\b[^>]*>/i);
  if (!open) return svg;
  let tag = open[0];

  if (!/\bviewBox\s*=/i.test(tag)) {
    tag = tag.replace(/<svg\b/i, `<svg viewBox="0 0 ${size} ${size}"`);
  }
  tag = QUOTED_ATTR("width").test(tag)
    ? tag.replace(QUOTED_ATTR("width"), `width="${size}"`)
    : tag.replace(/<svg\b/i, `<svg width="${size}"`);
  tag = QUOTED_ATTR("height").test(tag)
    ? tag.replace(QUOTED_ATTR("height"), `height="${size}"`)
    : tag.replace(/<svg\b/i, `<svg height="${size}"`);

  // 치환 문자열의 `$` 특수 처리를 피하기 위해 함수 형태로 교체.
  return svg.replace(open[0], () => tag);
}

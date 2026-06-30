// 사이드이펙트 CSS import (`import "./globals.css"`) 의 타입 선언.
// Next 빌드는 webpack 로더가 처리하지만, 단독 `tsc --noEmit` 통과를 위해 둔다.
declare module "*.css";

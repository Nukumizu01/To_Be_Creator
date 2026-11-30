/** demo 资产：确定性 logo（纯 SVG 形状，不依赖字体）。 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function writeDemoLogo(file: string, accent: string): void {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="120" viewBox="0 0 360 120">
  <g fill="none" fill-rule="evenodd">
    <rect x="8" y="24" width="72" height="72" rx="20" fill="${accent}" opacity="0.18"/>
    <rect x="8" y="24" width="72" height="72" rx="20" stroke="${accent}" stroke-width="4"/>
    <path d="M32 44 L32 76 L56 60 Z" fill="${accent}"/>
    <rect x="100" y="44" width="8" height="32" rx="4" fill="${accent}"/>
    <rect x="116" y="52" width="8" height="24" rx="4" fill="${accent}" opacity="0.75"/>
    <rect x="132" y="38" width="8" height="38" rx="4" fill="${accent}" opacity="0.55"/>
    <rect x="148" y="48" width="8" height="28" rx="4" fill="${accent}" opacity="0.8"/>
    <rect x="164" y="56" width="8" height="20" rx="4" fill="${accent}" opacity="0.5"/>
    <rect x="196" y="46" width="96" height="10" rx="5" fill="#F5F7FA" opacity="0.9"/>
    <rect x="196" y="66" width="128" height="10" rx="5" fill="#F5F7FA" opacity="0.55"/>
  </g>
</svg>
`;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, svg, "utf8");
}

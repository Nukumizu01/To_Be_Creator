import { useEffect, useState, type ReactNode } from "react";
import { continueRender, delayRender } from "remotion";

/**
 * 等字体真正可绘制再出帧。
 * 字体是打包进 bundle 的 woff2（@fontsource/noto-sans-sc），
 * 不依赖系统字体，Windows / Linux 渲染结果一致。
 */
export const FontGate: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [handle] = useState(() => delayRender("wait-for-brand-font"));

  useEffect(() => {
    let cancelled = false;
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    const ready = fonts
      ? Promise.all([
          fonts.load('400 64px "Noto Sans SC"', "字体"),
          fonts.load('700 64px "Noto Sans SC"', "字体"),
        ]).then(() => fonts.ready)
      : Promise.resolve();

    ready.finally(() => {
      if (!cancelled) continueRender(handle);
    });

    return () => {
      cancelled = true;
    };
  }, [handle]);

  return <>{children}</>;
};

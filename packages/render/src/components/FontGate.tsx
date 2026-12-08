import { useEffect, useState, type ReactNode } from "react";
import { continueRender, delayRender } from "remotion";

/**
 * 等字体真正可绘制再出帧。
 * 字体是打包进 bundle 的 woff2（@fontsource/noto-sans-sc），
 * 不依赖系统字体，Windows / Linux 渲染结果一致。
 */
export const FontGate: React.FC<{ children: ReactNode }> = ({ children }) => {
  // CJK serif 首次加载在 Windows 上偶尔会超过 Remotion 默认 28s；
  // 给字体加载留 60s，避免整条渲染被误判成失败。
  const [handle] = useState(() =>
    delayRender("wait-for-brand-font", { timeoutInMilliseconds: 60_000 }),
  );

  useEffect(() => {
    let cancelled = false;
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    const ready = fonts
      ? Promise.all([
          fonts.load('400 64px "Noto Sans SC"', "字体"),
          fonts.load('700 64px "Noto Sans SC"', "字体"),
          fonts.load('400 64px "Noto Serif SC"', "字体"),
          fonts.load('700 64px "Noto Serif SC"', "字体"),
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

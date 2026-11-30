#!/usr/bin/env node
/**
 * 验收脚本：用本机 Edge 无头模式走一遍三个确认点，并落截图。
 *
 *   node scripts/demo-shots.mjs [baseUrl]
 *
 * 前置：`pnpm --filter @video/web dev`（或 preview）已在 baseUrl 上跑着。
 * 产物：apps/web/screenshots/*.png
 *
 * 它不 mock 点击之外的东西：每一步都在真实 DOM 上点按钮，
 * 走的是 mock API → 确认卡 → resume → 预览 → 时间轴 的同一条链路。
 */

import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] ?? "http://127.0.0.1:4173";
const APP_DIR = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(APP_DIR, "screenshots");

const PORT = 9222;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findEdge() {
  const candidates = [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ];
  // 同步判断：交给 spawn 的 ENOENT 兜底
  return process.env.EDGE_PATH ?? candidates[0];
}

const browser = spawn(
  findEdge(),
  [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-allow-origins=*",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${join(APP_DIR, ".tmp-edge-profile")}`,
    "--window-size=1440,1000",
    "about:blank",
  ],
  { stdio: "ignore" },
);

browser.on("error", (error) => {
  console.error("启动浏览器失败：", error.message);
  process.exit(1);
});

function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (response) => {
        let data = "";
        response.on("data", (chunk) => (data += chunk));
        response.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch (error) {
            reject(error);
          }
        });
      })
      .on("error", reject);
  });
}

async function waitForDevtools() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const targets = await getJson(`http://127.0.0.1:${PORT}/json/list`);
      const page = targets.find((target) => target.type === "page");
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      /* 还没起来 */
    }
    await sleep(250);
  }
  throw new Error("DevTools 没起来");
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (event) => reject(new Error(String(event?.message ?? "ws error"))));
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  async eval(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "eval failed");
    return result.result?.value;
  }

  async goto(url) {
    await this.send("Page.navigate", { url });
    await this.waitReady();
  }

  async waitReady() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const state = await this.eval("document.readyState").catch(() => "loading");
      if (state === "complete") return;
      await sleep(100);
    }
  }

  async waitText(text, timeoutMs = 20000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const found = await this.eval(`document.body.innerText.includes(${JSON.stringify(text)})`);
      if (found) return true;
      await sleep(200);
    }
    throw new Error(`等待文案超时：${text}`);
  }

  async click(text) {
    const clicked = await this.eval(`(() => {
      const nodes = [...document.querySelectorAll("button, a")];
      const hit = nodes.find((node) => !node.disabled && node.textContent.trim().includes(${JSON.stringify(text)}));
      if (!hit) return false;
      hit.scrollIntoView({ block: "center" });
      hit.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`找不到可点击元素：${text}`);
    // 等 React 提交 + 浏览器绘制，避免截到上一帧的选中态
    await sleep(350);
  }

  async scrollTo(text) {
    await this.eval(`(() => {
      const nodes = [...document.querySelectorAll("h1,h2,h3,h4,p,section,div")];
      const hit = nodes.find((node) => node.textContent.trim().startsWith(${JSON.stringify(text)}));
      if (hit) hit.scrollIntoView({ block: "start" });
    })()`);
    await sleep(250);
  }

  async scrollToSelector(selector, block = "center") {
    await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (el) el.scrollIntoView({ block: ${JSON.stringify(block)} });
    })()`);
    await sleep(300);
  }

  async scrollToId(id) {
    await this.eval(`(() => {
      const el = document.getElementById(${JSON.stringify(id)});
      if (el) { el.scrollIntoView({ block: "start" }); window.scrollBy(0, -95); }
    })()`);
    await sleep(300);
  }

  async shot(name) {
    await sleep(150);
    const { data } = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    const file = join(OUT, `${name}.png`);
    writeFileSync(file, Buffer.from(data, "base64"));
    console.log(`  ✓ ${file}`);
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const wsUrl = await waitForDevtools();
  const cdp = new Cdp(wsUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });

  console.log("① 需求确认");
  await cdp.goto(`${BASE}/?reset=1&seed=brief#/agent/th_rain_neon`);
  await cdp.waitText("确认需求");
  await cdp.shot("01-confirm-brief");
  await cdp.scrollToSelector(".confirm-foot");
  await cdp.shot("01b-confirm-brief-cost");

  await cdp.click("确认需求");
  await cdp.waitText("确认大纲", 25000);
  console.log("② 大纲确认");
  await cdp.shot("02-confirm-outline");
  await cdp.scrollToSelector(".confirm-foot");
  await cdp.shot("02b-confirm-outline-cost");

  await cdp.click("确认大纲");
  await cdp.waitText("预览已就绪", 30000);
  console.log("③ 成片确认");
  await cdp.shot("03-confirm-render");

  await cdp.scrollToSelector(".player");
  await cdp.shot("03b-player-portrait");

  // 四种版式：talking-card / keyword 已在上面；data-viz 与 code-demo 按 M1 降级出片
  await cdp.click("信里数过的四季");
  await cdp.shot("03c-degraded-data-viz");
  await cdp.click("一行决定");
  await cdp.shot("03d-degraded-code-demo");

  await cdp.scrollTo("时间轴检视");
  await cdp.shot("04-timeline-inspector");

  console.log("③b 点问题跳证据帧");
  await cdp.scrollToSelector(".inspect-issues");
  await cdp.click("第五镜的字幕单行");
  await cdp.scrollToSelector(".player");
  await cdp.shot("04b-issue-evidence-jump");

  await cdp.click("确认成片");
  await cdp.waitText("成片已确认", 15000);
  await cdp.shot("05-done");

  console.log("④ 16:9 画幅");
  await cdp.goto(`${BASE}/?reset=1&seed=wide#/agent/th_rain_neon`);
  await cdp.waitText("预览已就绪", 30000);
  await cdp.scrollToSelector(".player");
  await cdp.shot("06-wide-16x9");

  console.log("⑤ 余额不足 → 充值后继续");
  await cdp.goto(`${BASE}/?reset=1&seed=low#/agent/th_rain_neon`);
  await cdp.waitText("确认需求");
  await cdp.click("确认需求");
  await cdp.waitText("充值后继续", 20000);
  await cdp.shot("07-insufficient-balance");
  await cdp.click("充值后继续");
  await cdp.waitText("确认大纲", 25000);
  await cdp.shot("08-resumed-after-topup");

  console.log("⑥ 设置 / 历史与额度 / 排版自检");
  await cdp.goto(`${BASE}/#/settings`);
  await cdp.waitText("画幅与分辨率");
  await cdp.shot("09-settings");
  await cdp.click("音色");
  await cdp.shot("09b-settings-voice");

  await cdp.goto(`${BASE}/#/projects`);
  await cdp.waitText("消耗明细");
  await cdp.shot("10-projects-ledger");
  await cdp.scrollToId("ledger");
  await cdp.shot("10b-ledger-table");

  await cdp.goto(`${BASE}/#/dev/overflow`);
  await cdp.waitText("测量结果", 20000);
  await cdp.shot("11-overflow-top");
  await cdp.scrollToId("measure");
  await cdp.shot("11-overflow-check");
  const report = await cdp.eval("JSON.stringify(window.__overflowReport ?? null)");
  console.log(`  排版自检：${report}`);

  console.log("⑦ 素材上传与授权");
  await cdp.goto(`${BASE}/?reset=1&seed=render#/agent/th_rain_neon`);
  await cdp.waitText("预览已就绪", 30000);
  await cdp.click("素材");
  await cdp.waitText("上传图片");
  await cdp.scrollToSelector(".agent-side", "end");
  await cdp.shot("12-assets-authorization");

  // 勾选授权 → 用 CDP 塞一个真实文件 → 走 onUpload
  await cdp.eval(`document.querySelector(".agree-row")?.click()`);
  const png = join(APP_DIR, "screenshots", ".upload-sample.png");
  writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64"));
  await cdp.send("DOM.enable");
  const input = await cdp.send("Runtime.evaluate", { expression: `document.querySelector(".up-grid input[type=file]")` });
  const objectId = input.result?.objectId;
  if (!objectId) throw new Error("找不到文件输入");
  await cdp.send("DOM.setFileInputFiles", { files: [png], objectId });
  await cdp.waitText("已授权", 10000);
  await cdp.shot("12b-assets-uploaded");
  rmSync(png, { force: true });

  cdp.ws.close();
  browser.kill();
  console.log("\n全部截图已写入 apps/web/screenshots/");
}

main().catch(async (error) => {
  console.error("✗", error.message);
  browser.kill();
  process.exit(1);
});

#!/usr/bin/env node
/**
 * 开发小工具：打印某个页面里若干选择器的布局信息。
 *   node scripts/dom-probe.mjs http://localhost:4173/?seed=outline#/agent/th_rain_neon ".thread" ".dock" ".agent"
 */

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const RAW_ARGS = process.argv.slice(2);
const url = RAW_ARGS[0];
const EVAL_INDEX = RAW_ARGS.indexOf("--eval");
const EVAL_EXPR = EVAL_INDEX >= 0 ? RAW_ARGS[EVAL_INDEX + 1] : null;
const SHOT_INDEX = RAW_ARGS.indexOf("--shot");
const SHOT_SELECTOR = SHOT_INDEX >= 0 ? RAW_ARGS[SHOT_INDEX + 1] : null;
const SHOT_FILE = SHOT_INDEX >= 0 ? RAW_ARGS[SHOT_INDEX + 2] : null;
const selectors = RAW_ARGS.slice(1).filter(
  (arg) => arg !== EVAL_EXPR && arg !== SHOT_SELECTOR && arg !== SHOT_FILE && !arg.startsWith("--"),
);
if (!url) {
  console.error("用法：node scripts/dom-probe.mjs <url> [selector...] [--eval <js>] [--shot <selector> <file>]");
  process.exit(1);
}

const APP_DIR = fileURLToPath(new URL("..", import.meta.url));
const PORT = 9223;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = spawn(
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  [
    "--headless=new",
    "--disable-gpu",
    "--remote-allow-origins=*",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${join(APP_DIR, ".tmp-edge-probe")}`,
    "--window-size=1440,1000",
    "about:blank",
  ],
  { stdio: "ignore" },
);

function getJson(target) {
  return new Promise((resolve, reject) => {
    http
      .get(target, (response) => {
        let data = "";
        response.on("data", (chunk) => (data += chunk));
        response.on("end", () => resolve(JSON.parse(data)));
      })
      .on("error", reject);
  });
}

let ws;
const pending = new Map();
let seq = 0;

function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  return result.result?.value;
}

async function main() {
  let target;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
      target = list.find((item) => item.type === "page")?.webSocketDebuggerUrl;
      if (target) break;
    } catch {
      /* wait */
    }
    await sleep(250);
  }
  if (!target) throw new Error("DevTools 没起来");

  ws = new WebSocket(target);
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve } = pending.get(message.id);
      pending.delete(message.id);
      resolve(message.result);
    }
  });
  await new Promise((resolve) => ws.addEventListener("open", resolve));
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url });
  await sleep(2500);

  const evalIndex = process.argv.indexOf("--eval");
  if (evalIndex !== -1 && EVAL_EXPR) {
    const value = await evaluate(EVAL_EXPR);
    console.log("eval →", JSON.stringify(value));
    await sleep(500);
  }

  const shotIndex = RAW_ARGS.indexOf("--shot");
  if (shotIndex !== -1) {
    const selector = RAW_ARGS[shotIndex + 1];
    const file = RAW_ARGS[shotIndex + 2];
    const rect = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    })()`);
    if (rect) {
      const { data } = await send("Page.captureScreenshot", {
        format: "png",
        clip: { ...rect, scale: 3 },
      });
      mkdirSync(join(APP_DIR, "screenshots"), { recursive: true });
      const target = join(APP_DIR, "screenshots", file);
      writeFileSync(target, Buffer.from(data, "base64"));
      console.log("shot →", target);
    }
  }

  const report = await evaluate(`(() => {
    const out = [];
    for (const selector of ${JSON.stringify(selectors)}) {
      for (const el of document.querySelectorAll(selector)) {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        out.push({
          selector,
          cls: el.className,
          text: (el.textContent || "").trim().slice(0, 40),
          top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height),
          overflow: s.overflow, display: s.display, position: s.position,
          scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
        });
      }
    }
    return { viewport: { h: innerHeight, w: innerWidth }, body: { scroll: document.body.scrollHeight }, out };
  })()`);
  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((error) => {
    console.error("✗", error.message);
    browser.kill();
    process.exitCode = 1;
  })
  .finally(() => {
    ws?.close();
    browser.kill();
    setTimeout(() => process.exit(process.exitCode ?? 0), 200);
  });

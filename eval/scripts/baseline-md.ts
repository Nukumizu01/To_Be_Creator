import { readFileSync, writeFileSync } from "node:fs";
import { toMarkdown } from "../src/report.js";
import type { Report } from "../src/types.js";

const jsonFile = new URL("../baseline/report.json", import.meta.url);
const report = JSON.parse(readFileSync(jsonFile, "utf8")) as Report;
writeFileSync(new URL("../baseline/report.md", import.meta.url), toMarkdown(report), "utf8");
console.log("baseline/report.md written");

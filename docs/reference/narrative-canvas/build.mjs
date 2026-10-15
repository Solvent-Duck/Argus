// Inlines the sample run into the canvas page. Run: node build.mjs
import { readFileSync, writeFileSync } from "node:fs";
const src = readFileSync(new URL("./src/canvas.src.html", import.meta.url), "utf8");
const run = readFileSync(new URL("./runs/sample-oil-gas.jsonl", import.meta.url), "utf8").replace(/<\/script/gi, "<\\/script");
writeFileSync(new URL("./canvas.html", import.meta.url), src.replace("__SAMPLE_JSONL__", run.trim()));
console.log("wrote canvas.html");

import { spawn } from "node:child_process";
import { resolve } from "node:path";

import { parseChapterArgs } from "../src/chapter_paths.js";

const args = parseChapterArgs();
const tsxCliPath = resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const tscCliPath = resolve(process.cwd(), "node_modules/typescript/lib/tsc.js");
const forwardedArgs = args.legacyRoot ? ["--legacy-root"] : ["--chapter", args.chapterId];

function runNodeStep(label: string, commandArgs: string[]): Promise<void> {
  return new Promise((resolveStep, rejectStep) => {
    console.log(`\n[process] ${label}`);
    const child = spawn(process.execPath, commandArgs, {
      cwd: process.cwd(),
      stdio: "inherit"
    });

    child.on("error", rejectStep);
    child.on("exit", (code) => {
      if (code === 0) {
        resolveStep();
        return;
      }
      rejectStep(new Error(`${label} failed with exit code ${code ?? "unknown"}`));
    });
  });
}

function runTsStep(label: string, scriptPath: string): Promise<void> {
  return runNodeStep(label, [tsxCliPath, scriptPath, ...forwardedArgs]);
}

console.log(`Processing chapter: ${args.legacyRoot ? "legacy root paths" : args.chapterId}`);

await runNodeStep("typecheck", [tscCliPath, "--noEmit"]);
await runTsStep("check inputs", "scripts/check_inputs.ts");
await runTsStep("inspect HTML", "scripts/inspect_html.ts");
await runTsStep("parse HTML to slide_data.json", "src/parse_html.ts");
await runTsStep("build PPTX", "src/generate_pptx.ts");
await runTsStep("export PDF", "scripts/export_pptx_to_pdf.ts");
await runTsStep("visual check", "scripts/visual_compare.ts");

console.log(`\n[process] Done: ${args.legacyRoot ? "legacy root paths" : args.chapterId}`);

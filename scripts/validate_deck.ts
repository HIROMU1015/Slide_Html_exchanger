import { spawn } from "node:child_process";
import { resolve } from "node:path";

import { parseChapterArgs } from "../src/chapter_paths.js";

const args = parseChapterArgs();
const tsxCliPath = resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
const forwardedArgs = args.legacyRoot ? ["--legacy-root"] : ["--chapter", args.chapterId];

function runStep(label: string, scriptPath: string): Promise<void> {
  return new Promise((resolveStep, rejectStep) => {
    console.log(`\n[validate] ${label}`);
    const child = spawn(process.execPath, [tsxCliPath, scriptPath, ...forwardedArgs], {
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

console.log(`Validating chapter: ${args.legacyRoot ? "legacy root paths" : args.chapterId}`);
await runStep("export PDF", "scripts/export_pptx_to_pdf.ts");
await runStep("visual check", "scripts/visual_compare.ts");

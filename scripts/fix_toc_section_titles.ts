import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";

import JSZip from "jszip";

interface Replacement {
  from: string;
  to: string;
  label: string;
}

interface FixStats {
  slidesTouched: Set<string>;
  titlesChanged: Map<string, number>;
}

const replacements: Replacement[] = [
  {
    label: "major02",
    from: "\u901a\u5e38Trotter\u304b\u3089\u76f8\u4e92\u4f5c\u7528\u63cf\u50cf\u3078",
    to: "\u901a\u5e38Trotter\u3068\u76f8\u4e92\u4f5c\u7528\u63cf\u50cf"
  },
  {
    label: "major05",
    from: "\u6570\u5024\u8a55\u4fa1\u3068\u8ad6\u6587\u306e\u4f4d\u7f6e\u3065\u3051",
    to: "\u6570\u5024\u8a55\u4fa1\u3068\u307e\u3068\u3081"
  }
];

const targetFontSize = "2200";

function argValue(name: string): string | undefined {
  const prefix = `${name}=`;
  for (let index = 0; index < process.argv.length; index += 1) {
    const arg = process.argv[index];
    if (arg === name) {
      return process.argv[index + 1];
    }
    if (arg?.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeXml(value: string): string {
  return value
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function shapeText(xml: string): string {
  return [...xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)]
    .map((match) => decodeXml(match[1] ?? ""))
    .join("");
}

function setTagSize(tag: string): string {
  if (/\bsz="\d+"/.test(tag)) {
    return tag.replace(/\bsz="\d+"/, `sz="${targetFontSize}"`);
  }
  return tag.replace(/\/?>$/, (ending) => ` sz="${targetFontSize}"${ending}`);
}

function titleRunProperties(shapeXml: string): string {
  const rPr = shapeXml.match(/<a:rPr\b[\s\S]*?<\/a:rPr>/)?.[0] ?? '<a:rPr lang="en-US" b="1"/>';
  return rPr.replace(/<a:rPr\b[^>]*>/, (tag) => setTagSize(tag));
}

function firstParagraphProperties(shapeXml: string): string {
  return shapeXml.match(/<a:pPr\b[\s\S]*?<\/a:pPr>|<a:pPr\b[^>]*\/>/)?.[0] ?? '<a:pPr marL="0" indent="0" algn="l"><a:buNone/></a:pPr>';
}

function bodyProperties(shapeXml: string): string {
  const bodyPr = shapeXml.match(/<a:bodyPr\b[\s\S]*?<\/a:bodyPr>|<a:bodyPr\b[^>]*\/>/)?.[0] ?? '<a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"/>';
  return bodyPr
    .replace(/<a:normAutofit\b[^>]*\/>/g, "<a:noAutofit/>")
    .replace(/<a:spAutoFit\b[^>]*\/>/g, "<a:noAutofit/>");
}

function endParaProperties(rPr: string): string {
  const openTag = rPr.match(/<a:rPr\b[^>]*>/)?.[0] ?? '<a:rPr lang="en-US"/>';
  const attrs = openTag
    .replace(/^<a:rPr/, "")
    .replace(/>$/, "")
    .replace(/\sb="[^"]*"/g, "")
    .replace(/\si="[^"]*"/g, "");
  return `<a:endParaRPr${attrs}/>`;
}

function replacementTextBody(shapeXml: string, text: string): string {
  const rPr = titleRunProperties(shapeXml);
  return [
    "<p:txBody>",
    bodyProperties(shapeXml),
    "<a:lstStyle/>",
    "<a:p>",
    firstParagraphProperties(shapeXml),
    `<a:r>${rPr}<a:t>${escapeXml(text)}</a:t></a:r>`,
    endParaProperties(rPr),
    "</a:p>",
    "</p:txBody>"
  ].join("");
}

function replacementForText(text: string): Replacement | undefined {
  return replacements.find((replacement) => text === replacement.from || text === replacement.to);
}

function replaceSlideXml(slideName: string, xml: string, stats: FixStats): string {
  let touched = false;
  const replaced = xml.replace(/<p:sp\b[\s\S]*?<\/p:sp>/g, (shapeXml) => {
    const replacement = replacementForText(shapeText(shapeXml));
    if (!replacement) {
      return shapeXml;
    }
    touched = true;
    stats.titlesChanged.set(replacement.label, (stats.titlesChanged.get(replacement.label) ?? 0) + 1);
    return shapeXml.replace(/<p:txBody\b[\s\S]*?<\/p:txBody>/, replacementTextBody(shapeXml, replacement.to));
  });

  if (touched) {
    stats.slidesTouched.add(slideName);
  }
  return replaced;
}

const input = argValue("--input");
const output = argValue("--output") ?? input;

if (!input || !output) {
  throw new Error("Usage: tsx scripts/fix_toc_section_titles.ts --input deck.pptx [--output deck.pptx]");
}

const inputPath = resolve(process.cwd(), input);
const outputPath = resolve(process.cwd(), output);
if (inputPath === outputPath) {
  const backupDir = resolve(process.cwd(), "dist", "backups");
  await mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupName = `${basename(input, extname(input))}.${stamp}${extname(input)}`;
  await copyFile(inputPath, resolve(backupDir, backupName));
  console.log(`Backup: ${resolve(backupDir, backupName)}`);
}

const zip = await JSZip.loadAsync(await readFile(inputPath));
const slideFiles = Object.values(zip.files)
  .filter((file) => /^ppt\/slides\/slide\d+\.xml$/.test(file.name))
  .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));

const stats: FixStats = {
  slidesTouched: new Set<string>(),
  titlesChanged: new Map<string, number>()
};

for (const file of slideFiles) {
  const xml = await file.async("string");
  const replaced = replaceSlideXml(file.name, xml, stats);
  if (replaced !== xml) {
    zip.file(file.name, replaced);
  }
}

await writeFile(outputPath, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));

console.log(`Input: ${inputPath}`);
console.log(`Output: ${outputPath}`);
console.log(`Slides touched: ${stats.slidesTouched.size}`);
for (const replacement of replacements) {
  console.log(`${replacement.label} titles changed: ${stats.titlesChanged.get(replacement.label) ?? 0}`);
}

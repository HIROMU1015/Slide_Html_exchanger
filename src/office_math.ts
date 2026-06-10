import { access, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import JSZip from "jszip";

import { inlineEquationMarkerPrefix } from "./rich_text.js";
import type { SlideData } from "./types.js";

export const nativeEquationObjectNamePrefix = "codex_native_equation__";

interface EquationRegistryEntry {
  latex?: string;
  html?: string;
  meaning?: string;
  paper_source?: string;
}

interface EquationRegistry {
  path?: string;
  entries: Record<string, EquationRegistryEntry>;
  warnings: string[];
}

interface EquationRegistryFile {
  registry?: Record<string, EquationRegistryEntry>;
  [key: string]: unknown;
}

export interface NativeEquationResult {
  registryPath?: string;
  expectedCount: number;
  markerCount: number;
  replacementCount: number;
  inlineExpectedCount: number;
  inlineMarkerCount: number;
  inlineReplacementCount: number;
  inlineMarkersLeft: number;
  nativeEquationCount: number;
  warnings: string[];
}

interface OmmlAtom {
  xml: string;
  narySymbol?: string;
}

interface LatexOmmlResult {
  xml: string;
  warnings: string[];
}

const commandText: Record<string, string> = {
  alpha: "α",
  beta: "β",
  gamma: "γ",
  Gamma: "Γ",
  delta: "δ",
  Delta: "Δ",
  epsilon: "ε",
  varepsilon: "ε",
  eta: "η",
  lambda: "λ",
  langle: "⟨",
  rangle: "⟩",
  ll: "≪",
  mu: "μ",
  pi: "π",
  sigma: "σ",
  tau: "τ",
  phi: "φ",
  varphi: "φ",
  psi: "ψ",
  Psi: "Ψ",
  omega: "ω",
  Omega: "Ω",
  infinity: "∞",
  infty: "∞",
  cdot: "⋅",
  cdots: "⋯",
  dagger: "†",
  times: "×",
  leq: "≤",
  le: "≤",
  geq: "≥",
  ge: "≥",
  neq: "≠",
  ne: "≠",
  pm: "±",
  "{": "{",
  "}": "}",
  approx: "≈",
  sim: "∼",
  lVert: "‖",
  rVert: "‖",
  Vert: "‖",
  vert: "|",
  to: "→",
  Rightarrow: "⇒",
  rightarrow: "→",
  uparrow: "↑",
  downarrow: "↓",
  "|": "‖"
};

const functionCommands = new Set(["exp", "sin", "cos", "tan", "log", "ln", "Tr"]);
const spacingCommands = new Set([",", ";", ":", "!", "quad", "qquad", " "]);
const ignoredSizingCommands = new Set(["left", "right", "big", "Big", "bigg", "Bigg"]);

export function nativeEquationObjectName(equationId: string | undefined): string | undefined {
  return equationId ? `${nativeEquationObjectNamePrefix}${equationId}` : undefined;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(resolve(process.cwd(), path));
    return true;
  } catch {
    return false;
  }
}

async function findEquationRegistryPath(inputDir: string): Promise<string | undefined> {
  const standardPath = `${inputDir}/equation_registry.json`;
  if (await exists(standardPath)) {
    return standardPath;
  }

  try {
    const files = await readdir(resolve(process.cwd(), inputDir));
    const registryFile = files
      .filter((file) => /equation_registry.*\.json$/i.test(file))
      .sort((left, right) => left.localeCompare(right))
      .at(0);
    return registryFile ? `${inputDir}/${registryFile}` : undefined;
  } catch {
    return undefined;
  }
}

async function loadEquationRegistry(inputDir: string): Promise<EquationRegistry> {
  const registryPath = await findEquationRegistryPath(inputDir);
  if (!registryPath) {
    return { entries: {}, warnings: [] };
  }

  try {
    const parsed = JSON.parse(await readFile(resolve(process.cwd(), registryPath), "utf8")) as EquationRegistryFile;
    const entries = parsed.registry && typeof parsed.registry === "object"
      ? parsed.registry
      : parsed as Record<string, EquationRegistryEntry>;
    return { path: registryPath, entries, warnings: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      path: registryPath,
      entries: {},
      warnings: [`Equation registry could not be read: ${registryPath}: ${message}`]
    };
  }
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
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
}

function textFromHtml(value: string): string {
  return decodeXml(value)
    .replace(/&nbsp;/g, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(sub|sup)>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function comparableEquationDisplay(value: string | undefined): string {
  return textFromHtml(value ?? "")
    .replace(/\s+/g, "")
    .replace(/[{}^()]/g, "")
    .trim();
}

function truncateForWarning(value: string, maxLength = 90): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

function mathRun(text: string): string {
  if (!text) {
    return "";
  }
  return `<m:r><m:t>${escapeXml(text)}</m:t></m:r>`;
}

function subscript(base: string, sub: string): string {
  return `<m:sSub><m:e>${base}</m:e><m:sub>${sub}</m:sub></m:sSub>`;
}

function superscript(base: string, sup: string): string {
  return `<m:sSup><m:e>${base}</m:e><m:sup>${sup}</m:sup></m:sSup>`;
}

function subscriptSuperscript(base: string, sub: string, sup: string): string {
  return `<m:sSubSup><m:e>${base}</m:e><m:sub>${sub}</m:sub><m:sup>${sup}</m:sup></m:sSubSup>`;
}

function fraction(numerator: string, denominator: string): string {
  return `<m:f><m:num>${numerator}</m:num><m:den>${denominator}</m:den></m:f>`;
}

function nary(symbol: string, sub: string | undefined, sup: string | undefined): string {
  const hideSub = sub ? "0" : "1";
  const hideSup = sup ? "0" : "1";
  const limitLocation = sub && sup ? "undOvr" : "subSup";
  return [
    "<m:nary>",
    `<m:naryPr><m:chr m:val="${escapeXml(symbol)}"/><m:limLoc m:val="${limitLocation}"/><m:subHide m:val="${hideSub}"/><m:supHide m:val="${hideSup}"/></m:naryPr>`,
    `<m:sub>${sub ?? ""}</m:sub>`,
    `<m:sup>${sup ?? ""}</m:sup>`,
    "<m:e/>",
    "</m:nary>"
  ].join("");
}

function delimiter(open: string, body: string, close: string): string {
  return [
    "<m:d>",
    `<m:dPr><m:begChr m:val="${escapeXml(open)}"/><m:endChr m:val="${escapeXml(close)}"/></m:dPr>`,
    `<m:e>${body}</m:e>`,
    "</m:d>"
  ].join("");
}

function accent(body: string, mark: string): string {
  return `<m:acc><m:accPr><m:chr m:val="${escapeXml(mark)}"/></m:accPr><m:e>${body}</m:e></m:acc>`;
}

function commandToPlain(command: string): string {
  return commandText[command] ?? command;
}

function rawLatexToPlain(value: string): string {
  return value.replace(/\\([a-zA-Z]+|.)/g, (_, command: string) => commandToPlain(command));
}

class LatexOmmlParser {
  private position = 0;
  private readonly warnings = new Set<string>();

  constructor(private readonly source: string) {}

  parse(): string {
    return this.parseExpression();
  }

  getWarnings(): string[] {
    return [...this.warnings];
  }

  private parseExpression(stop?: string): string {
    const parts: string[] = [];
    let closed = false;
    while (this.position < this.source.length) {
      if (stop && this.peek() === stop) {
        this.position += 1;
        closed = true;
        break;
      }
      if (!stop && this.peek() === "}") {
        break;
      }
      parts.push(this.parseScriptedAtom().xml);
    }
    if (stop && !closed) {
      this.warnings.add(`Unclosed LaTeX group before ${stop}.`);
    }
    return parts.join("");
  }

  private parseScriptedAtom(): OmmlAtom {
    let atom = this.parseAtom();
    let sub: string | undefined;
    let sup: string | undefined;

    while (true) {
      this.skipInlineWhitespace();
      const char = this.peek();
      if (char !== "_" && char !== "^") {
        break;
      }
      this.position += 1;
      const script = this.parseScriptArgument();
      if (char === "_") {
        sub = script;
      } else {
        sup = script;
      }
    }

    if (atom.narySymbol) {
      atom = { xml: nary(atom.narySymbol, sub, sup) };
    } else if (sub && sup) {
      atom = { xml: subscriptSuperscript(atom.xml, sub, sup) };
    } else if (sub) {
      atom = { xml: subscript(atom.xml, sub) };
    } else if (sup) {
      atom = { xml: superscript(atom.xml, sup) };
    }

    return atom;
  }

  private parseScriptArgument(): string {
    this.skipInlineWhitespace();
    if (this.peek() === "{") {
      this.position += 1;
      return this.parseExpression("}");
    }
    return this.parseAtom().xml;
  }

  private parseAtom(): OmmlAtom {
    const char = this.peek();
    if (!char) {
      return { xml: "" };
    }

    if (char === "{") {
      this.position += 1;
      return { xml: this.parseExpression("}") };
    }

    if (char === "\\") {
      return this.parseCommand();
    }

    this.position += 1;
    if (/\s/.test(char)) {
      return { xml: mathRun(" ") };
    }
    if (char === "(") {
      const body = this.tryParseBalancedDelimiter("(", ")");
      return body === undefined ? { xml: mathRun(char) } : { xml: delimiter("(", body, ")") };
    }
    if (char === "[") {
      const body = this.tryParseBalancedDelimiter("[", "]");
      return body === undefined ? { xml: mathRun(char) } : { xml: delimiter("[", body, "]") };
    }
    return { xml: mathRun(char === "-" ? "−" : char) };
  }

  private parseCommand(): OmmlAtom {
    this.position += 1;
    const command = this.readCommandName();

    if (spacingCommands.has(command)) {
      return { xml: mathRun(" ") };
    }
    if (ignoredSizingCommands.has(command)) {
      return { xml: "" };
    }
    if (command === "frac") {
      return { xml: fraction(this.parseRequiredGroup(), this.parseRequiredGroup()) };
    }
    if (command === "sqrt") {
      return { xml: `<m:rad><m:degHide m:val="1"/><m:deg/><m:e>${this.parseRequiredGroup()}</m:e></m:rad>` };
    }
    if (command === "sum") {
      return { xml: mathRun("∑"), narySymbol: "∑" };
    }
    if (command === "prod") {
      return { xml: mathRun("∏"), narySymbol: "∏" };
    }
    if (command === "int") {
      return { xml: mathRun("∫"), narySymbol: "∫" };
    }
    if (command === "mathcal") {
      return { xml: mathRun(this.mathcalText(this.readRequiredGroupRaw())) };
    }
    if (command === "mathrm" || command === "operatorname" || command === "text") {
      return { xml: mathRun(rawLatexToPlain(this.readRequiredGroupRaw())) };
    }
    if (command === "widetilde" || command === "tilde") {
      return { xml: accent(this.parseRequiredGroup(), "̃") };
    }
    if (functionCommands.has(command)) {
      return { xml: mathRun(command) };
    }
    if (commandText[command]) {
      return { xml: mathRun(commandText[command]) };
    }
    this.warnings.add(`Unsupported LaTeX command \\${command}; rendered as plain text.`);
    return { xml: mathRun(command) };
  }

  private tryParseBalancedDelimiter(open: string, close: string): string | undefined {
    const start = this.position;
    let depth = 1;
    for (let index = this.position; index < this.source.length; index += 1) {
      const char = this.source[index];
      if (char === "\\") {
        index += this.commandLengthAt(index + 1);
        continue;
      }
      if (char === open) {
        depth += 1;
      } else if (char === close) {
        depth -= 1;
        if (depth === 0) {
          const inner = this.source.slice(start, index);
          this.position = index + 1;
          return this.parseNested(inner);
        }
      }
    }
    this.warnings.add(`Unclosed delimiter ${open}${close}; rendered opening delimiter as text.`);
    return undefined;
  }

  private parseRequiredGroup(): string {
    this.skipInlineWhitespace();
    if (this.peek() !== "{") {
      return this.parseAtom().xml;
    }
    this.position += 1;
    return this.parseExpression("}");
  }

  private readRequiredGroupRaw(): string {
    this.skipInlineWhitespace();
    if (this.peek() !== "{") {
      return this.source[this.position++] ?? "";
    }

    this.position += 1;
    const start = this.position;
    let depth = 1;
    while (this.position < this.source.length) {
      const char = this.source[this.position++];
      if (char === "{") {
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          return this.source.slice(start, this.position - 1);
        }
      }
    }
    this.warnings.add("Unclosed raw LaTeX group.");
    return this.source.slice(start);
  }

  private parseNested(source: string): string {
    const parser = new LatexOmmlParser(source);
    const xml = parser.parse();
    for (const warning of parser.getWarnings()) {
      this.warnings.add(warning);
    }
    return xml;
  }

  private mathcalText(raw: string): string {
    const mapped: Record<string, string> = {
      A: "𝒜",
      B: "ℬ",
      C: "𝒞",
      D: "𝒟",
      E: "ℰ",
      F: "ℱ",
      G: "𝒢",
      H: "ℋ",
      I: "ℐ",
      J: "𝒥",
      K: "𝒦",
      L: "ℒ",
      M: "ℳ",
      N: "𝒩",
      O: "𝒪",
      P: "𝒫",
      Q: "𝒬",
      R: "ℛ",
      S: "𝒮",
      T: "𝒯",
      U: "𝒰",
      V: "𝒱",
      W: "𝒲",
      X: "𝒳",
      Y: "𝒴",
      Z: "𝒵"
    };
    return raw.split("").map((char) => mapped[char] ?? char).join("");
  }

  private readCommandName(): string {
    const start = this.position;
    while (/[a-zA-Z]/.test(this.peek())) {
      this.position += 1;
    }
    if (this.position > start) {
      return this.source.slice(start, this.position);
    }
    return this.source[this.position++] ?? "";
  }

  private commandLengthAt(position: number): number {
    let index = position;
    while (/[a-zA-Z]/.test(this.source[index] ?? "")) {
      index += 1;
    }
    return Math.max(1, index - position);
  }

  private skipInlineWhitespace(): void {
    while (/[ \t\r\n]/.test(this.peek())) {
      this.position += 1;
    }
  }

  private peek(): string {
    return this.source[this.position] ?? "";
  }
}

function latexToOmml(latex: string): LatexOmmlResult {
  const parser = new LatexOmmlParser(latex);
  const xml = parser.parse();
  return {
    xml,
    warnings: parser.getWarnings()
  };
}

function mathTextBody(omml: string): string {
  return [
    "<p:txBody>",
    '<a:bodyPr wrap="square" rtlCol="0" anchor="ctr"><a:spAutoFit/></a:bodyPr>',
    "<a:lstStyle/>",
    "<a:p>",
    '<a:pPr algn="ctr"/>',
    '<a14:m xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main">',
    '<m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">',
    `<m:oMath>${omml}</m:oMath>`,
    "</m:oMathPara>",
    "</a14:m>",
    '<a:endParaRPr lang="ja-JP"/>',
    "</a:p>",
    "</p:txBody>"
  ].join("");
}

function mathInlineRun(omml: string): string {
  return [
    '<a14:m xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main">',
    '<m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">',
    `<m:oMath>${omml}</m:oMath>`,
    "</m:oMathPara>",
    "</a14:m>"
  ].join("");
}

function textRun(text: string): string {
  return `<a:r><a:rPr lang="ja-JP"/><a:t>${escapeXml(text)}</a:t></a:r>`;
}

function inlineEquationIdFromMarker(marker: string): string | undefined {
  if (!marker.startsWith(inlineEquationMarkerPrefix) || !marker.endsWith("__")) {
    return undefined;
  }

  const body = marker.slice(inlineEquationMarkerPrefix.length, -"__".length);
  const match = body.match(/^(.*)_\d+$/);
  return match?.[1];
}

function inlineEquationRunPattern(): RegExp {
  const escapedPrefix = inlineEquationMarkerPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `<a:r\\b(?:(?!<\\/a:r>)[\\s\\S])*?<a:t[^>]*>(${escapedPrefix}[^<]+?_\\d+__)<\\/a:t>(?:(?!<\\/a:r>)[\\s\\S])*?<\\/a:r>`,
    "g"
  );
}

function inlineEquationMarkerMatches(xml: string): RegExpMatchArray[] {
  return [...xml.matchAll(inlineEquationRunPattern())];
}

function inlineEquationMarkerCount(xml: string): number {
  return inlineEquationMarkerMatches(xml).length;
}

function inlineEquationIdsFromHtml(html: string): string[] {
  const ids: string[] = [];
  for (const match of html.matchAll(/<span\b[^>]*>/gi)) {
    const tag = match[0];
    const classMatch = tag.match(/\bclass=(["'])(.*?)\1/i);
    const classes = (classMatch?.[2] ?? "").split(/\s+/).filter(Boolean);
    if (!classes.includes("inline-equation")) {
      continue;
    }
    const idMatch = tag.match(/\bdata-equation-id=(["'])(.*?)\1/i);
    const equationId = idMatch?.[2]?.trim();
    if (equationId) {
      ids.push(equationId);
    }
  }
  return ids;
}

async function sourceInlineEquationIds(slideData: SlideData, warnings: string[]): Promise<string[]> {
  try {
    const html = await readFile(resolve(process.cwd(), slideData.source.html), "utf8");
    return inlineEquationIdsFromHtml(html);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`Inline equation source HTML could not be read: ${slideData.source.html}: ${message}`);
    return [];
  }
}

function expectedInlineEquationCount(ids: string[], registry: EquationRegistry, warnings: string[]): number {
  const missing = new Set<string>();
  let count = 0;
  for (const equationId of ids) {
    if (registry.entries[equationId]?.latex?.trim()) {
      count += 1;
    } else {
      missing.add(equationId);
    }
  }

  for (const equationId of missing) {
    warnings.push(`Inline equation skipped: ${equationId} has no registered latex source.`);
  }
  return count;
}

function shapeXmls(xml: string): string[] {
  return [...xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/g)].map((match) => match[0]);
}

function cNvPrName(shapeXml: string): string | undefined {
  const match = shapeXml.match(/<p:cNvPr\b[^>]*\bname="([^"]*)"/);
  return match ? decodeXml(match[1] ?? "") : undefined;
}

function nativeEquationMarkerIds(xml: string): string[] {
  return shapeXmls(xml)
    .map(cNvPrName)
    .filter((name): name is string => Boolean(name?.startsWith(nativeEquationObjectNamePrefix)))
    .map((name) => name.slice(nativeEquationObjectNamePrefix.length));
}

function nativeEquationXmlCount(xml: string): number {
  return (xml.match(/<a14:m\b/g) ?? []).length;
}

function expectedNativeEquationCount(slideData: SlideData, registry: EquationRegistry): number {
  return slideData.slides
    .flatMap((slide) => slide.visualStructure.equations)
    .filter((equation) => equation.equationId && registry.entries[equation.equationId]?.latex?.trim())
    .length;
}

function registryDisplayWarnings(slideData: SlideData, registry: EquationRegistry): string[] {
  const warnings: string[] = [];

  for (const slide of slideData.slides) {
    for (const equation of slide.visualStructure.equations) {
      const equationId = equation.equationId;
      if (!equationId) {
        continue;
      }
      const registeredHtml = registry.entries[equationId]?.html;
      if (!registeredHtml) {
        continue;
      }

      const sourceDisplay = comparableEquationDisplay(equation.html ?? equation.text);
      const registryDisplay = comparableEquationDisplay(registeredHtml);
      if (sourceDisplay && registryDisplay && sourceDisplay !== registryDisplay) {
        warnings.push(
          `Equation registry HTML mismatch on slide ${slide.index} (${equationId}): source "${truncateForWarning(sourceDisplay)}" vs registry "${truncateForWarning(registryDisplay)}".`
        );
      }
    }
  }

  return warnings;
}

function replaceShape(shapeXml: string, registry: EquationRegistry, warnings: string[]): { xml: string; changed: boolean } {
  const name = cNvPrName(shapeXml);
  if (!name?.startsWith(nativeEquationObjectNamePrefix)) {
    return { xml: shapeXml, changed: false };
  }

  const equationId = name.slice(nativeEquationObjectNamePrefix.length);
  const latex = registry.entries[equationId]?.latex?.trim();
  if (!latex) {
    warnings.push(`Native equation skipped: ${equationId} has no registered latex source.`);
    return { xml: shapeXml, changed: false };
  }
  if (!/<p:txBody>[\s\S]*?<\/p:txBody>/.test(shapeXml)) {
    warnings.push(`Native equation skipped: ${equationId} text body was not found.`);
    return { xml: shapeXml, changed: false };
  }

  const omml = latexToOmml(latex);
  for (const warning of omml.warnings) {
    warnings.push(`Native equation ${equationId}: ${warning}`);
  }
  return {
    xml: shapeXml.replace(/<p:txBody>[\s\S]*?<\/p:txBody>/, mathTextBody(omml.xml)),
    changed: true
  };
}

function replaceSlideXml(xml: string, registry: EquationRegistry, warnings: string[]): { xml: string; replacementCount: number } {
  let replacementCount = 0;
  let nextIndex = 0;
  const parts: string[] = [];

  for (const shapeXml of shapeXmls(xml)) {
    const start = xml.indexOf(shapeXml, nextIndex);
    if (start < 0) {
      continue;
    }
    parts.push(xml.slice(nextIndex, start));
    const replaced = replaceShape(shapeXml, registry, warnings);
    if (replaced.changed) {
      replacementCount += 1;
    }
    parts.push(replaced.xml);
    nextIndex = start + shapeXml.length;
  }

  parts.push(xml.slice(nextIndex));
  return { xml: parts.join(""), replacementCount };
}

function replaceInlineEquationsInSlideXml(
  xml: string,
  registry: EquationRegistry,
  warnings: string[]
): { xml: string; markerCount: number; convertibleMarkerCount: number; replacementCount: number } {
  let markerCount = 0;
  let convertibleMarkerCount = 0;
  let replacementCount = 0;

  const replacedXml = xml.replace(
    inlineEquationRunPattern(),
    (runXml: string, marker: string) => {
      markerCount += 1;
      const equationId = inlineEquationIdFromMarker(marker);
      if (!equationId) {
        warnings.push(`Inline equation marker could not be parsed: ${marker}.`);
        return "";
      }

      const entry = registry.entries[equationId];
      const latex = entry?.latex?.trim();
      if (!latex) {
        const fallback = textFromHtml(entry?.html ?? equationId);
        return textRun(fallback || equationId);
      }

      convertibleMarkerCount += 1;
      const omml = latexToOmml(latex);
      for (const warning of omml.warnings) {
        warnings.push(`Inline equation ${equationId}: ${warning}`);
      }
      replacementCount += 1;
      return mathInlineRun(omml.xml);
    }
  );

  return { xml: replacedXml, markerCount, convertibleMarkerCount, replacementCount };
}

function inputDirFromSlideData(slideData: SlideData): string {
  return dirname(slideData.source.html);
}

export async function applyNativeEquationsToPptx(props: {
  pptxPath: string;
  slideData: SlideData;
}): Promise<NativeEquationResult> {
  const registry = await loadEquationRegistry(inputDirFromSlideData(props.slideData));
  const warnings = [...registry.warnings];
  const expectedCount = expectedNativeEquationCount(props.slideData, registry);
  const inlineIds = await sourceInlineEquationIds(props.slideData, warnings);
  const registryAvailable = Boolean(registry.path && Object.keys(registry.entries).length > 0);
  if (registryAvailable) {
    expectedInlineEquationCount(inlineIds, registry, warnings);
  }
  if (inlineIds.length > 0 && !registryAvailable) {
    warnings.push(`Inline equations found in source HTML (${inlineIds.length}) but no readable equation registry was available.`);
  }
  if (!registry.path || Object.keys(registry.entries).length === 0) {
    return {
      expectedCount: 0,
      markerCount: 0,
      replacementCount: 0,
      inlineExpectedCount: 0,
      inlineMarkerCount: 0,
      inlineReplacementCount: 0,
      inlineMarkersLeft: 0,
      nativeEquationCount: 0,
      warnings
    };
  }
  warnings.push(...registryDisplayWarnings(props.slideData, registry));

  const pptxAbsolutePath = resolve(process.cwd(), props.pptxPath);
  const zip = await JSZip.loadAsync(await readFile(pptxAbsolutePath));
  const slideFiles = Object.values(zip.files)
    .filter((file) => /^ppt\/slides\/slide\d+\.xml$/.test(file.name))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));

  let replacementCount = 0;
  let markerCount = 0;
  let inlineMarkerCount = 0;
  let inlineConvertibleMarkerCount = 0;
  let inlineReplacementCount = 0;
  let inlineMarkersLeft = 0;
  let nativeEquationCount = 0;
  for (const file of slideFiles) {
    const xml = await file.async("string");
    markerCount += nativeEquationMarkerIds(xml).length;
    const replaced = replaceSlideXml(xml, registry, warnings);
    replacementCount += replaced.replacementCount;
    const inlineReplaced = replaceInlineEquationsInSlideXml(replaced.xml, registry, warnings);
    inlineMarkerCount += inlineReplaced.markerCount;
    inlineConvertibleMarkerCount += inlineReplaced.convertibleMarkerCount;
    inlineReplacementCount += inlineReplaced.replacementCount;
    inlineMarkersLeft += inlineEquationMarkerCount(inlineReplaced.xml);
    if (replaced.replacementCount > 0 || inlineReplaced.markerCount > 0) {
      zip.file(file.name, inlineReplaced.xml);
    }
    nativeEquationCount += nativeEquationXmlCount(inlineReplaced.xml);
  }

  if (expectedCount !== markerCount) {
    warnings.push(`Native equation marker count mismatch: expected ${expectedCount}, found ${markerCount}.`);
  }
  if (expectedCount !== replacementCount) {
    warnings.push(`Native equation conversion count mismatch: expected ${expectedCount}, converted ${replacementCount}.`);
  }
  if (nativeEquationCount < replacementCount) {
    warnings.push(`Native equation XML count mismatch: converted ${replacementCount}, found ${nativeEquationCount} <a14:m> element(s).`);
  }
  const inlineExpectedCount = inlineConvertibleMarkerCount;
  if (inlineExpectedCount !== inlineConvertibleMarkerCount) {
    warnings.push(`Inline equation marker count mismatch: expected ${inlineExpectedCount}, found ${inlineConvertibleMarkerCount} convertible marker(s).`);
  }
  if (inlineExpectedCount !== inlineReplacementCount) {
    warnings.push(`Inline equation conversion count mismatch: expected ${inlineExpectedCount}, converted ${inlineReplacementCount}.`);
  }
  if (inlineMarkersLeft > 0) {
    warnings.push(`Inline equation marker cleanup mismatch: ${inlineMarkersLeft} marker(s) remained in slide XML.`);
  }

  if (replacementCount > 0 || inlineMarkerCount > 0) {
    await writeFile(pptxAbsolutePath, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  }

  return {
    registryPath: registry.path,
    expectedCount,
    markerCount,
    replacementCount,
    inlineExpectedCount,
    inlineMarkerCount,
    inlineReplacementCount,
    inlineMarkersLeft,
    nativeEquationCount,
    warnings
  };
}

import { colors, typography } from "./layout_rules.js";
import type { SlideCardStructure } from "./types.js";

export type PanelTemplateId =
  | "panel.default"
  | "panel.left-blue"
  | "panel.left-red"
  | "panel.top-blue"
  | "panel.equation"
  | "panel.key-line"
  | "panel.note";

export interface PanelTemplate {
  fill: string;
  line: string;
  lineWidth: number;
  rectRadius: number;
  leftBarColor?: string;
  leftBarWidth?: number;
  leftBarInsetY?: number;
  leftBarStyle?: "layered" | "rule";
  topBarColor?: string;
  topBarHeight?: number;
  topBarInsetX?: number;
  headerColor?: string;
  bodyColor?: string;
  headerSize?: number;
  bodySize?: number;
  shadow?: boolean;
}

export interface TocTemplate {
  titleSize: number;
  ruleColor: string;
  ruleWidthPt: number;
  numberSize: number;
  numberColor: string;
  inactiveNumberColor: string;
  itemTitleSize: number;
  itemTitleColor: string;
  inactiveTitleColor: string;
  subtitleSize: number;
  subtitleColor: string;
  inactiveSubtitleColor: string;
  marginX: number;
  titleY: number;
  ruleY: number;
  itemsY: number;
  columnGap: number;
  rowGap: number;
  rowHeight: number;
  numberWidth: number;
  numberGap: number;
}

export const panelTemplates = {
  "panel.default": {
    fill: colors.card,
    line: colors.border,
    lineWidth: 1,
    rectRadius: 0.08,
    headerColor: colors.primary,
    bodyColor: colors.text,
    headerSize: typography.cardHeaderSize,
    bodySize: typography.cardBodySize,
    shadow: true
  },
  "panel.left-blue": {
    fill: colors.primarySoft,
    line: colors.border,
    lineWidth: 1,
    rectRadius: 0.08,
    leftBarColor: colors.primaryAccent,
    leftBarWidth: 0.07,
    leftBarInsetY: 0.08,
    leftBarStyle: "layered",
    headerColor: colors.primaryAccent,
    bodyColor: colors.text,
    headerSize: typography.cardHeaderSize,
    bodySize: typography.cardBodySize,
    shadow: true
  },
  "panel.left-red": {
    fill: colors.accentSoft,
    line: colors.border,
    lineWidth: 1,
    rectRadius: 0.08,
    leftBarColor: colors.accent,
    leftBarWidth: 0.07,
    leftBarInsetY: 0.08,
    leftBarStyle: "layered",
    headerColor: colors.accent,
    bodyColor: colors.text,
    headerSize: typography.cardHeaderSize,
    bodySize: typography.cardBodySize,
    shadow: true
  },
  "panel.top-blue": {
    fill: colors.card,
    line: colors.border,
    lineWidth: 1,
    rectRadius: 0.08,
    topBarColor: colors.primaryAccent,
    topBarHeight: 0.07,
    topBarInsetX: 0.08,
    headerColor: colors.primary,
    bodyColor: colors.text,
    headerSize: typography.cardHeaderSize,
    bodySize: typography.cardBodySize,
    shadow: true
  },
  "panel.equation": {
    fill: colors.card,
    line: colors.border,
    lineWidth: 1,
    rectRadius: 0.06,
    leftBarColor: colors.accent,
    leftBarWidth: 0.055,
    leftBarInsetY: 0,
    leftBarStyle: "layered",
    bodyColor: colors.primary,
    bodySize: typography.equationSize,
    shadow: true
  },
  "panel.key-line": {
    fill: colors.background,
    line: colors.background,
    lineWidth: 0,
    rectRadius: 0.04,
    leftBarColor: colors.primaryAccent,
    leftBarWidth: 0.07,
    leftBarInsetY: 0.05,
    leftBarStyle: "rule",
    bodyColor: colors.primary,
    bodySize: typography.bodySize
  },
  "panel.note": {
    fill: colors.background,
    line: colors.background,
    lineWidth: 0,
    rectRadius: 0.04,
    bodyColor: colors.mutedText,
    bodySize: typography.noteSize
  }
} satisfies Record<PanelTemplateId, PanelTemplate>;

export const tocTemplate: TocTemplate = {
  titleSize: 33,
  ruleColor: colors.primary,
  ruleWidthPt: 1.2,
  numberSize: 31,
  numberColor: colors.primary,
  inactiveNumberColor: "94A3B8",
  itemTitleSize: 22,
  itemTitleColor: colors.primary,
  inactiveTitleColor: "94A3B8",
  subtitleSize: 16,
  subtitleColor: colors.text,
  inactiveSubtitleColor: "94A3B8",
  marginX: 0.9,
  titleY: 0.72,
  ruleY: 1.42,
  itemsY: 2.02,
  columnGap: 0.62,
  rowGap: 0.46,
  rowHeight: 1.32,
  numberWidth: 0.72,
  numberGap: 0.24
};

function hasClass(card: SlideCardStructure, className: string): boolean {
  return Boolean(card.classes?.includes(className));
}

export function templateForCard(card: SlideCardStructure): PanelTemplate {
  if (hasClass(card, "number-card")) {
    return panelTemplates["panel.top-blue"];
  }
  if (hasClass(card, "accent")) {
    return panelTemplates["panel.left-red"];
  }
  if (hasClass(card, "emphasis")) {
    return panelTemplates["panel.left-blue"];
  }
  return panelTemplates["panel.default"];
}

export function templateForEquation(): PanelTemplate {
  return panelTemplates["panel.equation"];
}

export function templateForKeyLine(): PanelTemplate {
  return panelTemplates["panel.key-line"];
}

export function templateForNote(): PanelTemplate {
  return panelTemplates["panel.note"];
}

export function templateForToc(): TocTemplate {
  return tocTemplate;
}

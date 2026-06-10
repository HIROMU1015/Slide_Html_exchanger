export const THEME = {
  colors: {
    primary: "0F172A",
    primaryAccent: "1D4ED8",
    primarySoft: "E2E8F0",
    accent: "B91C1C",
    accentSoft: "FEE2E2",
    text: "1E293B",
    mutedText: "64748B",
    cardBg: "FFFFFF",
    border: "CBD5E1",
    mutedBg: "F1F5F9",
    lightAccent: "FEE2E2",
    pageBg: "F8FAFC",
    white: "FFFFFF",
    yellowAccent: "FFD166"
  },
  fonts: {
    body: "Yu Gothic",
    fallback: "Arial",
    math: "Times New Roman"
  },
  spacing: {
    slideMarginX: 0.67,
    slideMarginY: 0.54,
    minGap: 0.16,
    cardPaddingX: 0.3,
    cardPaddingY: 0.22
  },
  text: {
    titleSize: 25.5,
    bodySize: 18,
    denseBodySize: 18,
    leadSize: 18,
    cardBodySize: 18,
    noteSize: 18,
    smallSize: 11.5,
    lineSpacingMultiple: 1.3
  },
  stroke: {
    titleRule: "CBD5E1",
    titleRuleWidthPt: 3,
    titleRuleShadow: {
      color: "94A3B8",
      transparency: 68,
      offsetY: 0.03,
      widthPt: 3
    },
    cardBorder: "CBD5E1",
    accent: "C0392B"
  }
} as const;

export type Theme = typeof THEME;

import { THEME } from "./theme.js";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const htmlCanvas = {
  widthPx: 1280,
  heightPx: 720
} as const;

export const slideCanvas = {
  layout: "LAYOUT_WIDE",
  widthInches: 13.333,
  heightInches: 7.5
} as const;

export const safeArea = {
  left: THEME.spacing.slideMarginX,
  top: THEME.spacing.slideMarginY,
  right: THEME.spacing.slideMarginX,
  bottom: THEME.spacing.slideMarginY
} as const;

export const regions = {
  title: {
    x: safeArea.left,
    y: safeArea.top,
    w: slideCanvas.widthInches - safeArea.left - safeArea.right,
    h: 0.62
  },
  body: {
    x: safeArea.left,
    y: 1.72,
    w: slideCanvas.widthInches - safeArea.left - safeArea.right,
    h: 5.16
  }
} as const;

export const titleRule = {
  x: regions.title.x,
  y: regions.title.y + regions.title.h + 0.1,
  w: regions.title.w,
  h: 0,
  color: THEME.stroke.titleRule,
  widthPt: THEME.stroke.titleRuleWidthPt,
  shadow: THEME.stroke.titleRuleShadow
} as const;

export const colors = {
  primary: THEME.colors.primary,
  primaryAccent: THEME.colors.primaryAccent,
  primarySoft: THEME.colors.primarySoft,
  accent: THEME.colors.accent,
  accentSoft: THEME.colors.accentSoft,
  background: THEME.colors.pageBg,
  text: THEME.colors.text,
  mutedText: THEME.colors.mutedText,
  border: THEME.colors.border,
  card: THEME.colors.cardBg,
  muted: THEME.colors.mutedBg,
  lightAccent: THEME.colors.lightAccent,
  paleBlue: THEME.colors.primarySoft,
  white: THEME.colors.white,
  yellowAccent: THEME.colors.yellowAccent
} as const;

export const fonts = {
  sans: THEME.fonts.body,
  fallbackSans: THEME.fonts.fallback,
  serif: THEME.fonts.math
} as const;

export const typography = {
  titleSize: THEME.text.titleSize,
  leadSize: THEME.text.leadSize,
  bodySize: THEME.text.bodySize,
  denseBodySize: THEME.text.denseBodySize,
  cardBodySize: THEME.text.cardBodySize,
  noteSize: THEME.text.noteSize,
  smallSize: THEME.text.smallSize,
  lineSpacingMultiple: THEME.text.lineSpacingMultiple,
  labelSize: THEME.text.bodySize,
  equationSize: 24,
  cardHeaderSize: THEME.text.bodySize
} as const;

export const defaultTextStyle = {
  fontFace: fonts.sans,
  titleSize: typography.titleSize,
  bodySize: typography.bodySize,
  captionSize: typography.smallSize,
  lineSpacingMultiple: typography.lineSpacingMultiple,
  color: colors.text
} as const;

export function pxToInX(px: number): number {
  return (px / htmlCanvas.widthPx) * slideCanvas.widthInches;
}

export function pxToInY(px: number): number {
  return (px / htmlCanvas.heightPx) * slideCanvas.heightInches;
}

export function inset(box: Box, amount: number): Box {
  return {
    x: box.x + amount,
    y: box.y + amount,
    w: Math.max(0, box.w - amount * 2),
    h: Math.max(0, box.h - amount * 2)
  };
}

export const layoutRules = {
  htmlCanvas,
  slideCanvas,
  safeArea,
  regions,
  titleRule,
  colors,
  fonts,
  typography
} as const;

export type LayoutRules = typeof layoutRules;

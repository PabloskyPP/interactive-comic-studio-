export type BubbleTypography = {
  fontSize: number;
  padding: number;
  lineHeight: number;
};

const PADDING_RATIO = 0.08;
const FONT_HEIGHT_RATIO = 0.22;
const FONT_WIDTH_RATIO = 0.09;
const MIN_FONT_SIZE = 6;
const MAX_FONT_SIZE = 96;

const round = (value: number): number => Math.round(value * 100) / 100;

/**
 * Política inicial: el margen es el 8 % del lado menor del bocadillo y el
 * tamaño de letra el menor entre el 22 % de la altura y el 9 % de la anchura
 * (acotado a 6–96 unidades de la viñeta). Al estar en unidades locales, el
 * texto escala con la viñeta y no depende de la resolución de la ilustración.
 */
export function bubbleTypography(width: number, height: number): BubbleTypography {
  const shortSide = Math.max(0, Math.min(width, height));
  const raw = Math.min(height * FONT_HEIGHT_RATIO, width * FONT_WIDTH_RATIO);
  const fontSize = Number.isFinite(raw) ? Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, raw)) : MIN_FONT_SIZE;
  return {
    fontSize: round(fontSize),
    padding: Number.isFinite(shortSide) ? round(shortSide * PADDING_RATIO) : 0,
    lineHeight: 1.2,
  };
}

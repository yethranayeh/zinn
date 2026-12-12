const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const ZERO_WIDTH_CODE_POINT = /^[\p{Mark}\p{Default_Ignorable_Code_Point}\p{Cc}]$/u;
// Built on first use, since both are slow to create and many commands never measure text.
let rgiEmoji: RegExp | undefined;
let segmenter: Intl.Segmenter | undefined;

export function graphemes(text: string) {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return segmenter.segment(text);
}

function isRgiEmoji(segment: string) {
  // The constructor permits Unicode-set matching with the ES2023 declaration target.
  rgiEmoji ??= new RegExp("^\\p{RGI_Emoji}$", "v");
  return rgiEmoji.test(segment);
}

function isWideEastAsian(codePoint: number) {
  // Unicode EastAsianWidth.txt lists the Hangul, CJK, kana, Yi and fullwidth blocks below.
  // https://www.unicode.org/Public/18.0.0/ucd/EastAsianWidth.txt
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff01 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1aff0 && codePoint <= 0x1afff) ||
    (codePoint >= 0x1b000 && codePoint <= 0x1b2ff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

export function displayWidth(text: string) {
  if (PRINTABLE_ASCII.test(text)) {
    return text.length;
  }

  let width = 0;
  for (const { segment } of graphemes(text)) {
    if ([...segment].every((point) => ZERO_WIDTH_CODE_POINT.test(point))) {
      continue;
    }

    if (isRgiEmoji(segment) || isWideEastAsian(segment.codePointAt(0)!)) {
      width += 2;
    } else {
      width += 1;
    }
  }

  return width;
}

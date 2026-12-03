import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fontkit from '@pdf-lib/fontkit';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const FONTS_DIR = path.join(__dirname, 'assets', 'fonts');

// Static URL references allow bundlers like Vercel's nft to trace every font asset.
const FONT_URLS = {
  'Kalam_400Regular.ttf': new URL('./assets/fonts/Kalam_400Regular.ttf', import.meta.url),
  'Kalam_700Bold.ttf': new URL('./assets/fonts/Kalam_700Bold.ttf', import.meta.url),
  'PatrickHand_400Regular.ttf': new URL('./assets/fonts/PatrickHand_400Regular.ttf', import.meta.url),
  'Caveat_400Regular.ttf': new URL('./assets/fonts/Caveat_400Regular.ttf', import.meta.url),
  'Caveat_600SemiBold.ttf': new URL('./assets/fonts/Caveat_600SemiBold.ttf', import.meta.url),
  'JetBrainsMono_400Regular.ttf': new URL('./assets/fonts/JetBrainsMono_400Regular.ttf', import.meta.url),
  'NotoSansMath_400Regular.ttf': new URL('./assets/fonts/NotoSansMath_400Regular.ttf', import.meta.url),
};

const FONT_FILES = {
  neat: {
    regular: 'Kalam_400Regular.ttf',
    bold: 'Kalam_700Bold.ttf',
    familyName: 'Kalam',
  },
  rounded: {
    regular: 'PatrickHand_400Regular.ttf',
    bold: 'PatrickHand_400Regular.ttf',
    familyName: 'Patrick Hand',
  },
  quick: {
    regular: 'Caveat_400Regular.ttf',
    bold: 'Caveat_600SemiBold.ttf',
    familyName: 'Caveat',
  },
  mono: {
    regular: 'JetBrainsMono_400Regular.ttf',
    familyName: 'JetBrains Mono',
  },
  math: {
    regular: 'NotoSansMath_400Regular.ttf',
    familyName: 'Noto Sans Math',
  },
};

const bufferCache = new Map();
const fontkitCache = new Map();

export function loadFontBuffer(filename) {
  let buf = bufferCache.get(filename);
  if (!buf) {
    const target = FONT_URLS[filename] ?? path.join(FONTS_DIR, filename);
    buf = fs.readFileSync(target);
    bufferCache.set(filename, buf);
  }
  return buf;
}

export function loadFontkitFont(filename) {
  let fk = fontkitCache.get(filename);
  if (!fk) {
    const buf = loadFontBuffer(filename);
    fk = fontkit.create(buf);
    fontkitCache.set(filename, fk);
  }
  return fk;
}

export function getHandwritingFontSpec(handwriting = 'neat') {
  return FONT_FILES[handwriting] ?? FONT_FILES.neat;
}

export function getFontSetForStyle(handwriting = 'neat') {
  const spec = getHandwritingFontSpec(handwriting);
  return {
    spec,
    regularFile: spec.regular,
    boldFile: spec.bold,
    monoFile: FONT_FILES.mono.regular,
    mathFile: FONT_FILES.math.regular,
    fkRegular: loadFontkitFont(spec.regular),
    fkBold: loadFontkitFont(spec.bold),
    fkMono: loadFontkitFont(FONT_FILES.mono.regular),
    fkMath: loadFontkitFont(FONT_FILES.math.regular),
  };
}

export function fontHasGlyph(fkFont, char) {
  const codePoint = char.codePointAt(0);
  if (codePoint === undefined) return true;
  if (codePoint <= 0x20) return true;
  return fkFont.hasGlyphForCodePoint(codePoint);
}

export function measureRunWidth(fkFont, text, fontSize) {
  if (!text) return 0;
  const run = fkFont.layout(text);
  const scale = fontSize / fkFont.unitsPerEm;
  let width = 0;
  for (const pos of run.positions) {
    width += pos.xAdvance * scale;
  }
  return width;
}

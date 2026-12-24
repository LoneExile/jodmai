/**
 * Places a line may be broken in a run that has none: a long address or number would widen a
 * whole mail on a phone, and a browser takes time that grows with the square of a run it finds
 * no place to break, seconds for a long one on a narrow page. Where the page puts a `<wbr>`
 * there, nothing is added to the words and a copied address stays whole.
 */

/** Thai, Lao, Burmese and Khmer: written without spaces, their words found by dictionary. */
const THAI = '\\u0e00-\\u0eff\\u1000-\\u109f\\u1780-\\u17ff';
/** Only very long runs of them need a place to break. */
const DICTIONARY = new RegExp(`[${THAI}]+`, 'g');
/**
 * Anything else a line may not be broken in; 30 characters fit the narrowest phone. Chinese,
 * Japanese and Korean letters may be broken between anyway, and so may Thai and its like once
 * there is enough of it to hold two words: each ends a run.
 */
const UNBROKEN = new RegExp(
  `(?:[^\\t\\n\\f\\r \\u200b\\u3041-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uac00-\\ud7a3${THAI}]+|(?<![${THAI}])[${THAI}]{1,7}(?![${THAI}]))+`,
  'g',
);
/** A zero-width space marks each place; one the sender wrote is such a place too. */
export const BREAK = '\u200b';
const SOFT_HYPHEN = '\u00ad';
const letters = new Intl.Segmenter();

/** Spaces that ask not to be broken: still a better place than the middle of a word. */
const NO_BREAK_SPACE = /[\u00a0\u202f]/;
/** As many characters as make a break worth its place on a line. */
const FEW = 10;

/** How much of a stretch to take up to such a space, or 0 when it has none. */
function afterSpace(stretch: string): number {
  const later = stretch.slice(FEW).search(NO_BREAK_SPACE);
  if (later >= 0) return FEW + later + 1;
  return Math.max(stretch.lastIndexOf('\u00a0'), stretch.lastIndexOf('\u202f')) + 1;
}

function breaker(runs: RegExp, longest: number): (piece: string) => string {
  let run = 0;
  return (piece) => {
    let written = '';
    let taken = 0;
    let end = 0;
    for (const match of piece.matchAll(runs)) {
      if (match.index !== end) run = 0;
      const [found] = match;
      const whole = found.length + run > longest ? letters.segment(found) : null;
      // Where the stretch being counted began in this run; below 0, in the pieces before.
      let from = -run;
      while (found.length - from > longest) {
        let at = from + longest;
        const start = Math.max(from, 0);
        const space = afterSpace(found.slice(start, at));
        if (space > 0) {
          at = start + space;
        } else {
          // Never inside what is read as one letter: an emoji, or a letter and its marks.
          const letter = whole?.containing(at);
          if (letter && letter.index < at) {
            // One longer than the stretch (thousands of marks on one another) ends it.
            at = letter.index > from ? letter.index : letter.index + letter.segment.length;
          }
        }
        const cut = match.index + at;
        if (cut > taken) {
          written += `${piece.slice(taken, cut)}${BREAK}`;
          taken = cut;
        }
        from = at;
      }
      run = found.length - from;
      end = match.index + found.length;
    }
    if (piece.length !== end) run = 0;
    return taken === 0 ? piece : written + piece.slice(taken);
  };
}

/**
 * Takes a text piece by piece, in reading order (the text nodes of a page, say), and gives
 * each back with a mark wherever a run so far has grown too long.
 */
export function unspacedBreaker(): (piece: string) => string {
  const dictionary = breaker(DICTIONARY, 200);
  const unbroken = breaker(UNBROKEN, 30);
  // A soft hyphen only says where a word may be split, and each split there is paid for with
  // the whole run.
  return (piece) => unbroken(dictionary(piece.replaceAll(SOFT_HYPHEN, '')));
}

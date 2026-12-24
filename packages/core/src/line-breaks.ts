/**
 * A browser takes time that grows with the square of a run it finds no place to break, the
 * more the narrower the sender makes the page: seconds for a long run, and above all for Thai,
 * Lao, Burmese and Khmer, which are written without spaces and broken by dictionary. A
 * zero-width space, which nobody sees, ends a run.
 */
const DICTIONARY = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]+/g;
/** Anything a line may not be broken in; long addresses stay whole. */
const UNBROKEN = /[^\t\n\f\r \u200b]+/g;
const BREAK = '\u200b';
const SOFT_HYPHEN = '\u00ad';

function breaker(runs: RegExp, longest: number): (piece: string) => string {
  let run = 0;
  return (piece) => {
    let written = '';
    let taken = 0;
    let end = 0;
    for (const match of piece.matchAll(runs)) {
      if (match.index !== end) run = 0;
      for (let at = longest - run; at < match[0].length; at += longest) {
        written += `${piece.slice(taken, match.index + at)}${BREAK}`;
        taken = match.index + at;
      }
      run = (run + match[0].length) % longest || longest;
      end = match.index + match[0].length;
    }
    if (piece.length !== end) run = 0;
    return taken === 0 ? piece : written + piece.slice(taken);
  };
}

/**
 * Takes a text piece by piece, in reading order (the text nodes of a page, say), and gives
 * each back with a break wherever a run so far has grown too long.
 */
export function unspacedBreaker(): (piece: string) => string {
  const dictionary = breaker(DICTIONARY, 200);
  const unbroken = breaker(UNBROKEN, 500);
  // A soft hyphen only says where a word may be split, and each split there is paid for with
  // the whole run.
  return (piece) => unbroken(dictionary(piece.replaceAll(SOFT_HYPHEN, '')));
}

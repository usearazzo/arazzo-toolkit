// text the CLI prints to a terminal or writes to a file, kept from acting as anything
// but text

// characters that make text read as other than it is: the bidirectional overrides and
// isolates, which reorder what follows them, and the line and paragraph separators
export const DECEPTIVE = /[\u202a-\u202e\u2066-\u2069\u2028\u2029]/;

// a character as JSON escapes one: \u202e
export const unicodeEscape = (char: string): string =>
  `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;

// text of the document or of an API can carry terminal control sequences, which
// erase lines or print a fake result: every control character but the line feed
// and the tab is written visibly, as \x1b, and every deceptive one as \u202e.
// Applied before any styling, so the CLI's own colours stay.
// The values the runner reports can be of another type than declared, such as the
// number an integer header parameter is sent with.
export const sanitize = (text: unknown): string =>
  String(text).replace(new RegExp(`(?![\\n\\t])\\p{Cc}|${DECEPTIVE.source}`, 'gu'), (char) =>
    DECEPTIVE.test(char)
      ? unicodeEscape(char)
      : `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`,
  );

// for text printed within a line (an id, a URL, a condition), where a line feed
// could also start a fake line of output
export const sanitizeLine = (text: unknown): string => sanitize(text).replaceAll('\n', '\\n');

// remove ANSI SGR escape sequences (e.g. chalk colors) so file output is plain
// text. Matches ESC[…m — the only sequences the stylish output emits. ESC is
// built from its code point to keep a raw control byte out of the source.
const ansiSgrPattern = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

export const stripAnsi = (text: string): string => text.replace(ansiSgrPattern, '');

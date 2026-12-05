// text of the document or of an API can be printed to a terminal: these keep it from
// acting as anything but text
// text of the document or of an API can carry terminal control sequences, which
// erase lines or print a fake result: every control character but the line feed
// and the tab is written visibly, as \x1b. Applied before any styling, so the
// CLI's own colours stay.
// The values the runner reports can be of another type than declared, such as the
// number an integer header parameter is sent with.
export const sanitize = (text: unknown): string =>
  String(text).replace(
    /(?![\n\t])\p{Cc}/gu,
    (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`,
  );

// for text printed within a line (an id, a URL, a condition), where a line feed
// could also start a fake line of output
export const sanitizeLine = (text: unknown): string => sanitize(text).replaceAll('\n', '\\n');

/**
 * The parsed absolute URL, or undefined for any other text. `URL.canParse` is in
 * Node.js only since 18.17.
 */
export const parseURL = (text: string): URL | undefined => {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
};

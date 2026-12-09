import chalk from 'chalk';

// the moss green of the UseArazzo palette: the one brand green that reads on a
// dark and on a light terminal. Chalk falls back to the terminal's own green
// where full colour is not supported, and prints the text as it is where there
// is no colour at all.
export const BRAND_COLOR = '#6BA543';
export const brand = chalk.hex(BRAND_COLOR);

export const BANNER = [
  '██    ██ ███████ ███████  █████  ██████   █████  ███████ ███████  ██████',
  '██    ██ ██      ██      ██   ██ ██   ██ ██   ██    ███     ███  ██    ██',
  '██    ██ ███████ █████   ███████ ██████  ███████   ███     ███   ██    ██',
  '██    ██      ██ ██      ██   ██ ██   ██ ██   ██  ███     ███    ██    ██',
  ' ██████  ███████ ███████ ██   ██ ██   ██ ██   ██ ███████ ███████  ██████',
].join('\n');

// the columns the letters of USE take, the space after them included
const USE_WIDTH = 25;

// every character of the banner takes one column
const BANNER_WIDTH = Math.max(...BANNER.split('\n').map((line) => [...line].length));

export interface BannerTerminal {
  readonly isTTY?: boolean;
  readonly columns?: number;
}

// --no-banner turns it off for the rest of the process, as --no-color does colour
let turnedOff = false;

export const turnBannerOff = (): void => {
  turnedOff = true;
};

// the banner is for a person at a terminal wide enough to hold it: never in piped
// or redirected output, which a program or a file reads, and never wrapped. It is
// on by default; --no-banner or USEARAZZO_BANNER=false turn it off
export const shouldShowBanner = (
  { isTTY, columns }: BannerTerminal,
  env: NodeJS.ProcessEnv = process.env,
): boolean =>
  !turnedOff &&
  env.USEARAZZO_BANNER !== 'false' &&
  isTTY === true &&
  columns !== undefined &&
  columns >= BANNER_WIDTH;

// the banner and the empty line after it, without the final line break (commander
// adds one to help text), or '' where stdout does not show it
export const bannerText = (): string => {
  if (!shouldShowBanner(process.stdout)) return '';
  return BANNER.split('\n')
    .map((line) => `${chalk.bold(line.slice(0, USE_WIDTH))}${brand(line.slice(USE_WIDTH))}\n`)
    .join('');
};

export const writeBanner = (): void => {
  const text = bannerText();
  if (text !== '') process.stdout.write(`${text}\n`);
};

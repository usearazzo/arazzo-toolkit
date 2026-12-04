import chalk from 'chalk';

// the moss green of the UseArazzo palette: the one brand green that reads on a
// dark and on a light terminal. Chalk falls back to the terminal's own green
// where full colour is not supported, and prints the text as it is where there
// is no colour at all.
export const brand = chalk.hex('#6BA543');

// a calmer shade of it, for what comes from the documents, the inputs or an API. Far
// enough from it to stay another colour on a terminal with 256 of them.
export const dataShade = chalk.hex('#5F8F6B');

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

// the banner is for a person at a terminal wide enough to hold it: never in piped
// or redirected output, which a program or a file reads, and never wrapped
export const shouldShowBanner = ({ isTTY, columns }: BannerTerminal): boolean =>
  isTTY === true && columns !== undefined && columns >= BANNER_WIDTH;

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

import { createRequire } from 'node:module';
import chalk from 'chalk';
import { Command } from 'commander';

import { bannerText } from './banner.ts';
import { links } from './help.ts';
import validate from './commands/validate/index.ts';
import runWorkflow from './commands/run-workflow/index.ts';

const require = createRequire(import.meta.url);
const { version } = require('../package.json') as { version: string };

export const program = new Command();

// NO_COLOR (https://no-color.org: set and not empty) turns colour off before
// anything is printed, on a terminal too and over FORCE_COLOR, which chalk alone
// lets win
if ((process.env.NO_COLOR ?? '') !== '') chalk.level = 0;

// a reader that closes the pipe early (`| head -1`) ends the output, not the command:
// without a listener the error ends the process, in the middle of a workflow run
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
  });
}

program
  .name('usearazzo')
  .description('UseArazzo CLI for Arazzo documents')
  .version(version)
  // a program option, so it is accepted before and after the command name; set
  // as it is parsed, ahead of the help, the banner and the command's output
  .option('--no-color', 'turn colour off (also NO_COLOR)')
  .on('option:no-color', () => {
    chalk.level = 0;
  })
  .option('--no-banner', 'do not show the banner (also USEARAZZO_BANNER=false)')
  .on('option:no-banner', () => {
    process.env.USEARAZZO_BANNER = 'false';
  })
  // over the help of the program and of every command; help written to stderr, for
  // a usage error, goes without it
  .addHelpText('beforeAll', ({ error }) => (error ? '' : bannerText()))
  .addHelpText('after', `\n${links}`);

program.addCommand(validate);
program.addCommand(runWorkflow);

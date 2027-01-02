import { createRequire } from 'node:module';
import chalk, { chalkStderr } from 'chalk';
import { Command } from 'commander';

import { bannerText, turnBannerOff } from './banner.ts';
import { COULD_NOT_RUN, exitOnUsageError, unknownOptionByName } from './errors.ts';
import { links } from './help.ts';
import validate from './commands/validate/index.ts';
import runWorkflow from './commands/run-workflow/index.ts';

const require = createRequire(import.meta.url);
const { version } = require('../package.json') as { version: string };

export const program = new Command();

// colour off on stdout and on stderr, which has the live line of run-workflow
const turnColorOff = (): void => {
  chalk.level = 0;
  chalkStderr.level = 0;
};

// NO_COLOR (https://no-color.org: set and not empty) turns colour off before
// anything is printed, on a terminal too and over FORCE_COLOR, which chalk alone
// lets win
if ((process.env.NO_COLOR ?? '') !== '') turnColorOff();

// a reader that closes the pipe early (`| head -1`) ends the output, not the command:
// without a listener the error ends the process, in the middle of a workflow run. Any
// other error, such as a full disk, means the output is lost: said once, it leaves the
// command to finish, its report files included, and fails it unless it failed already
let isOutputLost = false;
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE' || isOutputLost) return;
    isOutputLost = true;
    process.once('exit', () => {
      process.exitCode ||= COULD_NOT_RUN;
    });
    if (stream === process.stdout) {
      process.stderr.write(`Error: failed to write to stdout: ${error.message}\n`);
    }
  });
}

program
  .name('usearazzo')
  .description('UseArazzo CLI for Arazzo documents')
  .version(version)
  .exitOverride(exitOnUsageError)
  // a program option, so it is accepted before and after the command name; set
  // as it is parsed, ahead of the help, the banner and the command's output
  .option('--no-color', 'turn colour off (also NO_COLOR)')
  .on('option:no-color', turnColorOff)
  .option('--no-banner', 'do not show the banner (also USEARAZZO_BANNER=false)')
  .on('option:no-banner', turnBannerOff)
  // over the help of the program and of every command; help written to stderr, for
  // a usage error, goes without it
  .addHelpText('beforeAll', ({ error }) => (error ? '' : bannerText()))
  .addHelpText('after', `\n${links}`);

// an option of run-workflow written before the command name is refused here
Object.assign(program, { unknownOption: unknownOptionByName });

program.addCommand(validate);
program.addCommand(runWorkflow);

import { Command, InvalidArgumentError } from 'commander';

import { exitOnUsageError } from '../../exit.ts';
import { formatOption, removedOption } from '../../format/option.ts';
import { examples } from '../../help.ts';
import { parsePositiveInteger } from '../../parse.ts';
import action from './action.ts';
import { defaultFormat, formatChoices } from './formatters/index.ts';

// --workflow-id and --inputs are given at most once: making them repeatable later
// (several workflows, merged inputs) then breaks nobody, while "the last one wins"
// turning into something else would
const parseOnce = (value: string, previous: string | undefined): string => {
  if (previous !== undefined) {
    throw new InvalidArgumentError('can be given only once.');
  }
  return value;
};

// taken apart once the document has loaded and its source descriptions are known
const collect = (value: string, previous: readonly string[] = []): string[] => [...previous, value];

const command = new Command('run-workflow');

command
  .description('Run a workflow of an Arazzo document against its APIs')
  .argument('<document>', 'path or URL to the Arazzo document (JSON or YAML)')
  // an option rather than a required one, so a missing id is reported once the
  // document has loaded, with the ids it has
  .option('-w, --workflow-id <id>', 'the workflowId of the workflow to run', parseOnce)
  .option(
    '--inputs <file|json>',
    'the workflow inputs: a JSON object if it starts with "{", else a JSON or YAML file',
    parseOnce,
  )
  .option(
    '--server <[source=]url>',
    'server of the source description named source, or without source= of every OpenAPI source description of the document (repeatable)',
    collect,
  )
  .option('--no-validate-inputs', 'do not validate the inputs against the workflow inputs schema')
  .option(
    '--timeout <ms>',
    'stop the run, loading included, after this many milliseconds',
    parsePositiveInteger,
  )
  .option('--max-steps <n>', 'stop the run after this many step attempts', parsePositiveInteger)
  .option(
    '--verbose',
    'show the request and response of each step, the actions not taken and the output values; in the json report, add the requests and responses to the result',
  )
  .option(
    '--no-progress',
    'do not show the line of the step in flight on a terminal (also USEARAZZO_PROGRESS=false)',
  )
  .option(
    '--no-mask-secrets',
    'print credentials and other secrets as they are: for debugging on your own machine',
  )
  .addOption(formatOption(formatChoices, defaultFormat))
  .option(
    '--json',
    "shorthand for --format json: the runner's result at the end, instead of the progress",
  )
  .addOption(removedOption('-r, --reporter <name=file>'))
  .option(
    '-c, --config <file>',
    'configuration file (default: first of usearazzo.config.{js,mjs,cjs}, .usearazzo.{yaml,yml,json} or usearazzo.{yaml,yml,json} in the cwd)',
  )
  .option(
    '--no-js-config',
    'do not load a JavaScript configuration file (also USEARAZZO_JS_CONFIG=false)',
  )
  .addHelpText(
    'after',
    examples([
      'usearazzo run-workflow adopt-pet.arazzo.yaml --workflow-id adoptPet',
      'usearazzo run-workflow adopt-pet.arazzo.yaml -w adoptPet --inputs inputs.yaml',
      'usearazzo run-workflow adopt-pet.arazzo.yaml -w adoptPet --inputs \'{"petId": 7}\' --server http://localhost:8080/api',
      'usearazzo run-workflow adopt-pet.arazzo.yaml -w adoptPet --format json=result.json',
    ]),
  )
  .exitOverride(exitOnUsageError)
  .action(action);

export default command;

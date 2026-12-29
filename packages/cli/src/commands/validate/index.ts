import { Command, Option } from 'commander';

import { exitOnUsageError } from '../../exit.ts';
import { formatOption, removedOption } from '../../format/option.ts';
import { examples } from '../../help.ts';
import { parsePositiveInteger } from '../../parse.ts';
import action, { defaultFailSeverity, failSeverityChoices } from './action.ts';
import { defaultFormat, formatChoices } from './formatters/index.ts';

const command = new Command('validate');

command
  .description('Validate and lint an Arazzo document')
  .argument('<document>', 'path or URL to the Arazzo document (JSON or YAML)')
  .addOption(formatOption(formatChoices, defaultFormat))
  .option('--json', 'shorthand for --format json')
  .addOption(removedOption('-o, --output <file>'))
  .option(
    '-c, --config <file>',
    'configuration file (default: first of usearazzo.config.{js,mjs,cjs}, .usearazzo.{yaml,yml,json} or usearazzo.{yaml,yml,json} in the cwd)',
  )
  .option(
    '--no-js-config',
    'do not load a JavaScript configuration file (also USEARAZZO_JS_CONFIG=false)',
  )
  .option('--json-schema-validation', 'enable JSON Schema (AJV) validation')
  .option('--max-problems <n>', 'maximum number of problems to report', parsePositiveInteger)
  .addOption(
    new Option('--fail-severity <severity>', 'minimum diagnostic severity that fails the run')
      .choices(failSeverityChoices)
      .default(defaultFailSeverity),
  )
  .addHelpText(
    'after',
    examples([
      'usearazzo validate petstore-order.arazzo.yaml',
      'usearazzo validate https://example.com/petstore-order.arazzo.yaml --json',
      'usearazzo validate petstore-order.arazzo.yaml --fail-severity warning',
      'usearazzo validate petstore-order.arazzo.yaml --format json=report.json',
    ]),
  )
  .exitOverride(exitOnUsageError)
  .action(action);

export default command;

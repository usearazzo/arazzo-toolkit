import { DiagnosticSeverity, type Diagnostic } from 'vscode-languageserver-types';

import { loadConfig } from '../../config/index.ts';
import { formatters, defaultFormat } from './formatters/index.ts';
import { COULD_NOT_RUN, FAILED, SUCCEEDED } from '../../exit.ts';
import { stdoutFormat, type FormatSpec } from '../../format.ts';
import { checkOutputFiles, destination, errorMessage } from '../../output.ts';

export interface ValidateActionOptions {
  format?: FormatSpec[];
  json?: boolean;
  jsonSchemaValidation?: boolean;
  maxProblems?: number;
  failSeverity?: string;
  config?: string;
  // --no-js-config, under the name commander derives from the flag
  jsConfig?: boolean;
}

// --fail-severity choices, mapped to their LSP severity. Error is the most
// severe (smallest numeric value).
const failSeverities: Record<string, DiagnosticSeverity> = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
  hint: DiagnosticSeverity.Hint,
};

export const failSeverityChoices = Object.keys(failSeverities);

export const defaultFailSeverity = 'error';

// a diagnostic fails the run when its severity is at least as severe as the
// --fail-severity threshold (Error is most severe = smallest numeric value)
const isFailure = (diagnostic: Diagnostic, threshold: DiagnosticSeverity): boolean =>
  diagnostic.severity !== undefined && diagnostic.severity <= threshold;

// LSP leaves an absent severity to the client; treat it as an error everywhere
// (exit code, sort order, formatters) rather than in some places only
const withSeverity = (diagnostic: Diagnostic): Diagnostic =>
  diagnostic.severity === undefined
    ? { ...diagnostic, severity: DiagnosticSeverity.Error }
    : diagnostic;

const action = async (source: string, opts: ValidateActionOptions): Promise<void> => {
  try {
    const specs = opts.format ?? [];
    const printed = stdoutFormat(specs, { json: opts.json, defaultFormat });
    const files = specs.flatMap(({ name, file }) => (file === undefined ? [] : [{ name, file }]));
    checkOutputFiles(
      files.map(({ file }) => file),
      { document: source, config: opts.config },
    );

    // precedence: validator defaults < configuration file < command-line flags. A flag
    // only overrides when given, so an absent --json-schema-validation keeps the
    // configuration file's choice.
    const languageService =
      (await loadConfig({ config: opts.config, allowJsConfig: opts.jsConfig })).languageService ??
      {};
    const context = opts.jsonSchemaValidation
      ? {
          ...languageService,
          validationContext: { ...languageService.validationContext, jsonSchemaValidation: true },
        }
      : languageService;

    // the validator pulls in the language service, a heavy (~seconds) import, so it
    // is loaded lazily rather than at module top level - otherwise `--help` and
    // `--version` would pay the cost too
    const { validateURI } = await import('@usearazzo/validator');
    const diagnostics = (await validateURI(source, context)).map(withSeverity);

    const threshold = failSeverities[opts.failSeverity ?? defaultFailSeverity];
    const failed = diagnostics.some((diagnostic) => isFailure(diagnostic, threshold));

    // sort once, then cap once, so the JSON and human outputs report the same
    // diagnostics in the same (line:column:severity) order. The exit code above
    // is computed from the full set, so --max-problems never masks a failure.
    const sorted = [...diagnostics].sort(
      (a, b) =>
        a.range.start.line - b.range.start.line ||
        a.range.start.character - b.range.start.character ||
        (a.severity ?? DiagnosticSeverity.Error) - (b.severity ?? DiagnosticSeverity.Error),
    );
    const reported =
      typeof opts.maxProblems === 'number' && opts.maxProblems > 0
        ? sorted.slice(0, opts.maxProblems)
        : sorted;

    // a file that cannot be written leaves the others, and fails the command: a CI job
    // would go on without the report it asked for
    let unwritten = false;
    for (const { name, file } of [{ name: printed, file: undefined }, ...files]) {
      const rendered = formatters[name](reported, { path: source, total: diagnostics.length });
      destination(file, (message) => {
        unwritten = true;
        process.stderr.write(`Error: ${message}\n`);
      })(`${rendered}\n`);
    }

    // set the exit code and let the process exit naturally. Calling process.exit()
    // here would terminate before an async (piped) stdout write drains, truncating
    // large output at the ~64KB pipe buffer.
    if (failed) process.exitCode = FAILED;
    else process.exitCode = unwritten ? COULD_NOT_RUN : SUCCEEDED;
  } catch (error: unknown) {
    process.stderr.write(`Error: ${errorMessage(error)}\n`);
    process.exitCode = COULD_NOT_RUN;
  }
};

export default action;

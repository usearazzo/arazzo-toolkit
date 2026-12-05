// the last lines of every help: where the documentation and the issue tracker are
export const links = [
  'Docs: https://usearazzo.com/docs/cli/',
  'Issues: https://github.com/usearazzo/arazzo-toolkit/issues',
].join('\n');

// an Examples block for the end of a command's help, then the links. The
// commands carry no prompt, so a line pastes into a shell as it is.
export const examples = (commands: readonly string[]): string =>
  ['', 'Examples:', ...commands.map((line) => `  ${line}`), '', links].join('\n');

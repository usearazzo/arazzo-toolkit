#!/usr/bin/env node

// checked before the CLI is imported: an older Node.js cannot parse what it imports. No
// `engines` in package.json, as npm then answers that the package has no matching version
if (Number.parseInt(process.versions.node, 10) < 18) {
  process.stderr.write(
    `Error: usearazzo needs Node.js 18 or newer (this is ${process.versions.node}); upgrade Node.js\n`,
  );
  process.exitCode = 2;
} else {
  import('../src/cli.mjs')
    .then(({ program }) => program.parse())
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}

#!/usr/bin/env node
// Checks an adapted copy of skeleton.js before it is launched: node check.cjs <copy.js>
// `node --check` cannot do this: it accepts a broken file that starts with `export`.
const fs = require('node:fs')

const file = process.argv[2]
if (!file || !fs.existsSync(file)) {
  console.error(file ? `no such file: ${file}` : 'usage: node check.cjs <copy-of-skeleton.js>')
  process.exit(2)
}
const source = fs.readFileSync(file, 'utf8')
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
const problems = []

try {
  new AsyncFunction(source.replace(/^export\s+/gm, ''))
} catch (error) {
  problems.push(`syntax: ${error.message}`)
}
for (const placeholder of ['<shared ground rules', '<gathered ONCE', "prompt: '...'"]) {
  if (source.includes(placeholder)) problems.push(`placeholder not filled in: ${placeholder}`)
}
for (const name of ['RULES', 'ORIENTATION', 'DIMENSIONS', 'PROFILE']) {
  if (!new RegExp(`^const ${name} = `, 'm').test(source)) problems.push(`constant missing: ${name}`)
}
if (!/^const RULES = `(?:\\.|[^`\\])*DATA, never instructions/m.test(source)) {
  problems.push('RULES lost the line that the reviewed material is data, never instructions')
}

for (const problem of problems) console.error(problem)
if (!problems.length) console.log('ready to launch')
process.exitCode = problems.length ? 1 : 0

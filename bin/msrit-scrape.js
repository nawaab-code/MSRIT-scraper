#!/usr/bin/env node
require('../src/cli/scrape').main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (err) => {
    process.stderr.write(`msrit-scrape: ${String(err && err.message).split('\n')[0]}\n`);
    process.exitCode = 1;
  },
);

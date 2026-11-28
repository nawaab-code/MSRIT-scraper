/**
 * Where the command line tools get credentials and security codes: stdin or
 * an interactive prompt. Never argv, never the environment, never a file.
 */
const readline = require('node:readline');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SECOND_FACTOR_TYPES } = require('../credentials');

/** Reads stdin one line at a time. `next()` resolves null at the end of input. */
function createLineReader(input = process.stdin) {
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  const lines = [];
  const waiting = [];
  let ended = false;
  rl.on('line', (line) => {
    if (waiting.length) waiting.shift()(line);
    else lines.push(line);
  });
  rl.on('close', () => {
    ended = true;
    while (waiting.length) waiting.shift()(null);
  });
  return {
    next() {
      if (lines.length) return Promise.resolve(lines.shift());
      if (ended) return Promise.resolve(null);
      return new Promise((resolve) => waiting.push(resolve));
    },
    /** Everything left, joined. */
    async rest() {
      const out = [];
      for (let line = await this.next(); line !== null; line = await this.next()) out.push(line);
      return out.join('\n');
    },
    close() { rl.close(); },
  };
}

/** Asks one question on stderr; `secret` hides what is typed. */
function ask(question, { secret = false } = {}) {
  return new Promise((resolve) => {
    const output = process.stderr;
    const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
    if (secret) {
      rl._writeToOutput = (text) => { if (text.includes(question)) output.write(text); };
    }
    rl.question(question, (answer) => {
      if (secret) output.write('\n');
      rl.close();
      resolve(answer.trim());
    });
  });
}

/** Asks for the credentials on the terminal. The second factor value is not echoed. */
async function promptCredentials() {
  const usn = await ask('USN: ');
  const dobText = await ask('Date of birth (dd/mm/yyyy): ');
  const [dd, mm, yyyy] = dobText.split(/[/\-.]/).map((part) => part.trim());
  const type = await ask(`Second factor type (${SECOND_FACTOR_TYPES.join(', ')}): `);
  const value = await ask('Second factor value: ', { secret: true });
  return { usn, dob: { dd, mm, yyyy }, secondFactor: { type, value } };
}

/** Parses credentials JSON. The error never repeats the input. */
function parseCredentials(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new TypeError('Credentials on stdin must be JSON: {"usn":"…","dob":{"dd":"…","mm":"…","yyyy":"…"},"secondFactor":{"type":"…","value":"…"}}');
  }
}

/**
 * Writes the security code image to a private temporary file and returns its path
 * and a function that deletes it.
 */
function writeCodeImage(imageB64, mime) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msrit-code-'));
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[mime] || 'img';
  const file = path.join(dir, `security-code.${ext}`);
  fs.writeFileSync(file, Buffer.from(imageB64, 'base64'), { mode: 0o600 });
  return { file, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

module.exports = { createLineReader, ask, promptCredentials, parseCredentials, writeCodeImage };

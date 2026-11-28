/**
 * What the library may and may not do. It is a library: it reads no
 * environment, loads no `.env`, never exits the process, and its only runtime
 * dependency is Playwright.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { builtinModules } = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const ALLOWED_PACKAGES = new Set(['playwright-core']);

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

/** Every module a file asks for with a literal `require('x')`. */
function requiredModules(file) {
  const source = fs.readFileSync(file, 'utf8');
  return [...source.matchAll(/\brequire\(\s*(['"`])([^'"`]+)\1\s*\)/g)].map((m) => m[2]);
}

const files = sourceFiles(SRC);
const everything = [...files, ...sourceFiles(path.join(ROOT, 'bin')), ...sourceFiles(path.join(ROOT, 'tools'))];
const rel = (file) => path.relative(ROOT, file);

test('there are files to check', () => {
  assert.ok(files.length >= 20, `only ${files.length} files under src`);
});

test('library files import only each other, Playwright and Node built-ins', () => {
  const offenders = [];
  for (const file of files) {
    for (const spec of requiredModules(file)) {
      if (spec.startsWith('.')) {
        const target = path.resolve(path.dirname(file), spec);
        if (target !== SRC && !target.startsWith(SRC + path.sep)) offenders.push(`${rel(file)} requires ${spec}`);
      } else if (!spec.startsWith('node:') && !builtinModules.includes(spec) && !ALLOWED_PACKAGES.has(spec)) {
        offenders.push(`${rel(file)} requires ${spec}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test('nothing reads the environment, loads a .env file or exits the process', () => {
  for (const file of everything) {
    const source = fs.readFileSync(file, 'utf8');
    assert.ok(!/process\.env/.test(source), `${rel(file)} reads process.env`);
    assert.ok(!/dotenv/.test(source), `${rel(file)} mentions dotenv`);
    assert.ok(!/process\.exit\(/.test(source), `${rel(file)} calls process.exit`);
  }
});

test('the library does not print: output is the caller\'s `log` function or the CLI', () => {
  for (const file of files.filter((f) => !f.includes(`${path.sep}cli${path.sep}`))) {
    const source = fs.readFileSync(file, 'utf8');
    assert.ok(!/console\.(log|error|warn|info)/.test(source), `${rel(file)} prints`);
  }
});

test('loading every library module pulls in nothing outside src and node_modules', () => {
  const script = `
    const path = require('path');
    const fs = require('fs');
    const src = ${JSON.stringify(SRC)};
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []);
    for (const file of walk(src)) require(file);
    const loaded = Object.keys(require.cache).filter((f) => !f.includes('node_modules') && !f.startsWith(src + path.sep));
    process.stdout.write(JSON.stringify(loaded));
  `;
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), []);
});

test('the package entry point exposes the documented API', () => {
  const api = require('..');
  for (const name of ['createSession', 'scrape', 'STAGES', 'validateCredentials', 'checkPortalIdentity', 'PortalAuthError', 'PortalSecurityCodeError', 'ChromeNotInstalledError', 'RateLimitedError', 'weeksFromDayTables', 'parseDashboardIdentity', 'deptCodeFromUsn']) {
    assert.ok(api[name] !== undefined, `missing export ${name}`);
  }
  assert.equal(typeof api.createSession, 'function');
  assert.equal(typeof api.scrape, 'function');
});

const { spawn } = require('node:child_process');
const path = require('node:path');

/** One sequential HTTP session per browser login. Private input/output stays in pipes. */
class ScraplingReader {
  constructor(python = process.platform === 'win32' ? 'python' : 'python3') {
    this.python = python;
    this.child = null;
    this.pending = null;
    this.starting = null;
    this.closed = false;
  }

  start() {
    if (this.closed) return Promise.reject(new Error('Scrapling unavailable'));
    // Login may prepare the process while the first detail awaits readiness.
    // Both callers must share the handshake, never consume it as page data.
    this.starting ||= this.launch();
    return this.starting;
  }

  async launch() {
    this.child = spawn(this.python, ['-u', path.join(__dirname, 'scrapling_reader.py')], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let buffer = '';
    this.child.stdin.on('error', () => this.fail());
    this.child.on('error', () => this.fail());
    this.child.on('exit', () => this.fail());
    this.child.stdout.on('data', chunk => {
      buffer += chunk.toString();
      if (Buffer.byteLength(buffer) > 2 * 1024 * 1024) { this.fail(); return; }
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        try {
          const result = JSON.parse(line);
          if (!this.pending) { this.fail(); return; }
          const pending = this.pending; this.pending = null;
          clearTimeout(pending.timer); pending.resolve(result);
        } catch { this.fail(); return; }
      }
    });
    const ready = await this.wait(5_000);
    if (!ready.ready) { this.close(); throw new Error('Scrapling unavailable'); }
  }

  wait(timeout) {
    if (this.pending) throw new Error('Overlapping Scrapling reads are not supported');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(), timeout);
      this.pending = { resolve, reject, timer };
    });
  }

  async read(input) {
    await this.start();
    if (!this.child) throw new Error('Scrapling unavailable');
    const result = this.wait(20_000);
    this.child.stdin.write(JSON.stringify(input) + '\n');
    return result;
  }

  fail() {
    this.close();
  }

  close() {
    this.closed = true;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new Error('Scrapling unavailable'));
      this.pending = null;
    }
    const child = this.child; this.child = null;
    if (child) { child.stdin.destroy(); child.kill(); }
  }
}

module.exports = { ScraplingReader };

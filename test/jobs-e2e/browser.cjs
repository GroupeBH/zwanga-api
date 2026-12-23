'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { minimalEnvironment } = require('../load/isolation.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Chromium DevTools, no installed browser library and no user's browser profile. */
class IsolatedBrowser {
  pending = new Map();
  counter = 0;
  errors = [];
  serverErrors = [];
  blocked = 0;
  requests = [];
  async start(executable, origin, allowPort = () => {}) {
    this.directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'zwanga-jobs-browser-'),
    );
    this.process = spawn(
      executable,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        '--remote-debugging-address=127.0.0.1',
        `--user-data-dir=${this.directory}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--disable-default-apps',
        '--disable-extensions',
        '--disable-gpu',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--no-proxy-server',
        'about:blank',
      ],
      { env: minimalEnvironment(), stdio: 'ignore', windowsHide: true },
    );
    let launchError;
    this.process.once('error', (error) => {
      launchError = error;
    });
    const marker = path.join(this.directory, 'DevToolsActivePort');
    for (let i = 0; !fs.existsSync(marker); i++) {
      if (launchError || this.process.exitCode !== null || i > 100)
        throw new Error('Isolated Chromium startup failed');
      await sleep(100);
    }
    const [port, endpoint] = fs
      .readFileSync(marker, 'utf8')
      .trim()
      .split(/\r?\n/);
    this.port = Number(port);
    allowPort(this.port);
    // CDP uses only its own process's loopback port. Caller temporarily allows it.
    this.socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
    });
    this.socket.addEventListener('message', (event) => {
      const data = JSON.parse(event.data);
      if (data.id) {
        const task = this.pending.get(data.id);
        if (!task) return;
        this.pending.delete(data.id);
        clearTimeout(task.timer);
        data.error
          ? task.reject(new Error(data.error.message))
          : task.resolve(data.result);
      } else if (data.method === 'Fetch.requestPaused') {
        const url = data.params.request.url;
        const allowed = url.startsWith(origin + '/') || url.startsWith('data:');
        if (!allowed) this.blocked++;
        void this.send(
          allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest',
          {
            requestId: data.params.requestId,
            ...(!allowed ? { errorReason: 'BlockedByClient' } : {}),
          },
          data.sessionId,
        ).catch(() => {});
      } else if (data.method === 'Runtime.exceptionThrown')
        this.errors.push(data.params.exceptionDetails.text);
      else if (data.method === 'Network.responseReceived' && data.params.response.status >= 500) {
        this.serverErrors.push(data.params.response.status);
      } else if (data.method === 'Network.requestWillBeSent') {
        const { url, method, postData } = data.params.request;
        this.requests.push({ url, method, postData }); // Synthetic request bodies only, never headers/tokens.
      }
    });
    const { targetId } = await this.send(
      'Target.createTarget',
      { url: 'about:blank' },
      null,
    );
    this.session = (
      await this.send(
        'Target.attachToTarget',
        { targetId, flatten: true },
        null,
      )
    ).sessionId;
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
    await this.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }
  send(method, params = {}, sessionId = this.session) {
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP timeout: ' + method));
      }, 30000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(
        JSON.stringify({
          id,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        }),
      );
    });
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      );
    return result.result.value;
  }
  async until(expression, timeout = 20000) {
    const end = Date.now() + timeout;
    // Page.navigate/Page.reload acknowledge the navigation before the new
    // document has a body. Do not read stale/absent UI, and do not swallow real
    // JavaScript exceptions from the condition once the document is available.
    while (!(await this.evaluate(`document.body !== null && (${expression})`))) {
      if (Date.now() > end)
        throw new Error(
          'Browser condition timeout: ' +
            expression +
            '\n' +
            (await this.evaluate("document.body?.innerText ?? '<document not ready>'")).slice(0, 2200),
        );
      await sleep(120);
    }
  }
  click(text) {
    return this.evaluate(
      `(() => {const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(text)} && !x.disabled); if(!b)throw Error('Button unavailable'); b.click();})()`,
    );
  }
  fill(selector, value) {
    return this.evaluate(
      `(() => {const input=document.querySelector(${JSON.stringify(selector)}); if(!input)throw Error('Field unavailable'); Object.getOwnPropertyDescriptor(input.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)}); input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
  }
  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', {
      format: 'png',
    });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  }
  async stop() {
    if (this.socket?.readyState === WebSocket.OPEN)
      await this.send('Browser.close', {}, null).catch(() => {});
    this.socket?.close();
    for (const task of this.pending.values()) {
      clearTimeout(task.timer);
      task.reject(new Error('Browser closed'));
    }
    this.pending.clear();
    if (this.process && this.process.exitCode === null) {
      // Do not leave the losing timeout/listener alive after the other branch wins.
      // This timer previously kept Jest open after an otherwise completed UI run.
      await new Promise((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          this.process.removeListener('exit', finish);
          resolve();
        };
        const timer = setTimeout(finish, 3000);
        this.process.once('exit', finish);
      });
      if (this.process.exitCode === null) this.process.kill();
    }
    if (
      this.directory &&
      path
        .resolve(this.directory)
        .startsWith(
          path.resolve(os.tmpdir()) + path.sep + 'zwanga-jobs-browser-',
        )
    ) {
      // Chromium child processes / Windows antivirus can retain profile handles
      // briefly after the browser exits. Async retries also let close events drain.
      await fs.promises.rm(this.directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }
  }
}
module.exports = { IsolatedBrowser };

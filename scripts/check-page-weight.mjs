import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { readFile, writeFile } from 'node:fs/promises';
const option = name => process.argv.find(x => x.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const root = option('root') ?? process.cwd();
const port = Number(option('port') ?? 3194);
const routes = ['/','/docs','/app','/app/requests','/app/inspect','/app/batch','/app/recipients','/app/activity','/app/assets','/app/receipt','/learn/practice'];
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: root, stdio: 'ignore' });
let browser;
try {
  let ready = false;
  for (let n = 0; n < 100; n++) { if (child.exitCode !== null) throw Error('Production server exited before startup'); try { if ((await fetch(`http://127.0.0.1:${port}`)).ok) { ready = true; break; } } catch {} await new Promise(r => setTimeout(r, 100)); }
  if (!ready) throw Error('Production server did not start');
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) });
  const report = {};
  const failures = [];
  const limits = JSON.parse(await readFile(new URL('./page-weight-limits.json', import.meta.url), 'utf8'));
  for (const route of routes) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const scripts = new Map();
    const pending = [];
    page.on('response', response => { if (response.request().resourceType() === 'script' && response.url().includes('/_next/')) pending.push(response.body().then(body => scripts.set(response.url(), body))); });
    const response = await page.goto(`http://127.0.0.1:${port}${route}`);
    if (response.status() !== 200) throw Error(`Bad route: ${route}`);
    await page.waitForLoadState('networkidle');
    await Promise.all(pending);
    const bodies = [...scripts.values()];
    const scriptFiles = [...scripts.entries()].map(([url, body]) => ({ file: new URL(url).pathname, rawBytes: body.length, gzipBytes: gzipSync(body).length })).sort((a, b) => b.gzipBytes - a.gzipBytes);
    report[route] = { rawBytes: scriptFiles.reduce((n,file) => n + file.rawBytes, 0), gzipBytes: scriptFiles.reduce((n,file) => n + file.gzipBytes, 0), scriptCount: scriptFiles.length, files: scriptFiles };
    if ((route === '/' || route === '/docs') && bodies.some(body => /XDR (?:Read|Write) Error/.test(body.toString()))) throw Error(`Stellar XDR implementation unexpectedly loaded on ${route}`);
    if (!option('record') && report[route].gzipBytes > limits[route]) {
      const largest = report[route].files.slice(0, 3).map(file => `${file.file}=${file.gzipBytes}`).join(', ');
      failures.push(`${route} exceeded its gzip JS budget: ${report[route].gzipBytes} > ${limits[route]}; largest scripts: ${largest}`);
    }
    await context.close();
  }
  console.log(JSON.stringify(report, null, 2));
  if (option('record')) await writeFile(option('record'), JSON.stringify(report, null, 2) + '\n');
  if (failures.length) throw Error(`Production JavaScript budgets failed:\n${failures.join('\n')}`);
} finally { await browser?.close(); if (child.exitCode === null) { child.kill('SIGTERM'); await new Promise(resolve => child.once('exit', resolve)); } }

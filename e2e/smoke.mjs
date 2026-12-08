// Smoke E2E: serve this repo, verify render + CV download on desktop + mobile.
// Requires Playwright + Chromium:
//   npm install
//   npx playwright install chromium
// Run:  npm run e2e

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = process.env.SMOKE_ROOT ? path.resolve(process.env.SMOKE_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

function serve() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = url === '/' ? 'index.html' : url.replace(/^\//, '');
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const server = await serve();
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const failures = [];

async function check(viewport, label) {
  const page = await browser.newPage({ viewport, acceptDownloads: true });
  const consoleErrors = [];
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  const failedRequests = [];
  page.on('requestfailed', (req) => failedRequests.push(`${req.url()} ${req.failure()?.errorText}`));
  page.on('response', (resp) => { if (resp.status() >= 400 && resp.url().startsWith(base)) failedRequests.push(`${resp.status()} ${resp.url()}`); });

  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForTimeout(1200); // let sections reveal

  const title = await page.title();
  const hasHero = await page.locator('h1').count();
  if (!title || hasHero < 1) failures.push(`${label}: page did not render (title=${JSON.stringify(title)})`);

  const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  if (horizontalOverflow) failures.push(`${label}: horizontal overflow`);

  if (consoleErrors.length) failures.push(`${label} console errors: ${consoleErrors.join(' | ')}`);
  if (failedRequests.length) failures.push(`${label} failed requests: ${failedRequests.slice(0, 5).join(' | ')}`);

  // CV download
  const cvLink = page.locator('a[href$="Fadi_Abu_Saleh_CV.pdf"][download]').first();
  const cvCount = await page.locator('a[href$="Fadi_Abu_Saleh_CV.pdf"][download]').count();
  if (cvCount < 1) failures.push(`${label}: no Download CV link found`);
  else {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      cvLink.click(),
    ]);
    const suggested = download.suggestedFilename();
    if (suggested !== 'Fadi_Abu_Saleh_CV.pdf') failures.push(`${label}: unexpected download name ${suggested}`);
    const saved = await download.path();
    if (!saved) failures.push(`${label}: download did not complete`);
    else {
      const head = Buffer.alloc(4);
      const fd = fs.openSync(saved, 'r');
      fs.readSync(fd, head, 0, 4, 0);
      fs.closeSync(fd);
      if (head.toString('utf8') !== '%PDF') failures.push(`${label}: downloaded CV is not a PDF`);
      const size = fs.statSync(saved).size;
      if (size < 1000) failures.push(`${label}: downloaded CV suspiciously small (${size})`);
    }
  }
  await page.close();
}

try {
  await check({ width: 1440, height: 900 }, 'desktop');
  await check({ width: 390, height: 844 }, 'mobile');
} catch (err) {
  failures.push(`exception: ${err.message}`);
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error('FAIL\n' + failures.map((f) => `- ${f}`).join('\n'));
  process.exit(1);
}
console.log('PASS: render desktop+mobile, no console/request errors, CV downloads a real PDF');

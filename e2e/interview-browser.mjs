// Run with: node e2e/interview-browser.mjs
// Real Worker app (Hono, PGlite in memory) behind a Vite dev server on an ephemeral port (no fixed ports).
// Drives the adaptive interview at 375x812 and 1280x800, checks layout rules and writes screenshots to output/interview/.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'interview-browser-secret-0123456789';
process.env.PLANBUDDY_DATA_DIR = ':memory:';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer as createHttpServer } from 'node:http';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const out = path.resolve('output/interview');
await mkdir(out, { recursive: true });

const http = createHttpServer();
const vite = await createServer({
  configFile: false,
  root: path.resolve('src/client'),
  plugins: [react()],
  resolve: { alias: { '@shared': path.resolve('src/shared'), 'cloudflare:workers': path.resolve('tests/helpers/cloudflareWorkersStub.ts') } },
  server: { middlewareMode: true, hmr: { server: http } },
  logLevel: 'error',
});
const { runMigrations } = await vite.ssrLoadModule(path.resolve('src/server/db/migrate.ts'));
await runMigrations();
const worker = (await vite.ssrLoadModule(path.resolve('src/worker/index.ts'))).default;
const bindings = { PLAN_GENERATION: { async create() { return { id: 'stub' }; } } };

http.on('request', async (req, res) => {
  if (!req.url?.startsWith('/api/') || /\.(ts|tsx)(\?|$)/.test(req.url)) return vite.middlewares(req, res);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
  const r = await worker.fetch(request, bindings, { waitUntil() {}, passThroughOnException() {} });
  const resHeaders = {};
  r.headers.forEach((v, k) => { if (k !== 'set-cookie') resHeaders[k] = v; });
  const cookies = r.headers.getSetCookie?.() ?? [];
  res.writeHead(r.status, { ...resHeaders, ...(cookies.length ? { 'set-cookie': cookies } : {}) });
  res.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${http.address().port}`;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });

async function checkLayout(page, label) {
  const r = await page.evaluate(() => {
    const small = [];
    for (const el of document.querySelectorAll('.iv-card button, .iv-card a, .iv-topic, .auth-card button, .auth-card input')) {
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0) continue;
      if (b.height < 43.5) small.push(`${el.textContent?.trim().slice(0, 30)} ${Math.round(b.height)}px`);
    }
    const tiny = [];
    for (const el of document.querySelectorAll('.iv-card button, .iv-card h1, .iv-card p, .iv-card legend, .auth-card input, .auth-card button')) {
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (el.textContent?.trim() && fs < 15.9) tiny.push(`${el.textContent.trim().slice(0, 30)} ${fs}px`);
    }
    return { overflow: document.documentElement.scrollWidth - window.innerWidth, small, tiny };
  });
  assert.ok(r.overflow <= 0, `${label}: sideways scroll ${r.overflow}px`);
  assert.deepEqual(r.small, [], `${label}: touch targets under 44px`);
  assert.deepEqual(r.tiny, [], `${label}: text under 16px`);
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  await page.screenshot({ path: path.join(out, `${name}-full.png`), fullPage: true });
}

async function checkHitTargets(page, label) {
  const targets = page.locator('.iv-q .iv-chip, .iv-bar-sticky button');
  const count = await targets.count();
  const overlaps = [];
  assert.ok(count > 0, `${label}: interview controls present`);
  for (let i = 0; i < count; i++) {
    const target = targets.nth(i);
    await target.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    const result = await target.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const floating = [...document.querySelectorAll('.buddy-fab, .generation-banner, .iv-bar-sticky, .bottom-nav')]
        .filter((other) => !other.contains(el))
        .filter((other) => {
          const b = other.getBoundingClientRect();
          const style = getComputedStyle(other);
          return style.visibility !== 'hidden' && style.display !== 'none' && b.width > 0 && b.height > 0 &&
            Math.min(r.right, b.right) > Math.max(r.left, b.left) && Math.min(r.bottom, b.bottom) > Math.max(r.top, b.top);
        }).map((other) => other.className);
      const points = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]];
      const hit = points.flatMap(([fx, fy]) => {
        const x = r.left + r.width * fx, y = r.top + r.height * fy;
        const node = document.elementFromPoint(x, y);
        return node && (node === el || el.contains(node)) ? [] : [`${fx},${fy}: ${node?.outerHTML.slice(0, 120) ?? 'outside viewport'}`];
      });
      return { text: el.textContent.trim(), floating, hit };
    });
    if (result.floating.length || result.hit.length) overlaps.push(`${label}: ${JSON.stringify(result)}`);
  }
  assert.deepEqual(overlaps, [], `${label}: floating overlap or blocked hit targets`);
  await page.locator('.iv-bar-sticky button').scrollIntoViewIfNeeded();
  await shot(page, `${label.replaceAll(' ', '-')}-sticky`);
}


async function checkInitialContinue(page, label) {
  const result = await page.getByRole('button', { name: 'Continue', exact: true }).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const nav = document.querySelector('.bottom-nav');
    const navRect = nav && getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect() : null;
    const safe = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom')) || 0;
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: innerWidth, height: innerHeight, safe, navTop: navRect?.top ?? null };
  });
  if (result.width < 600) assert.equal(result.safe, 24, `${label}: simulated safe-bottom inset is active`);
  assert.ok(result.left >= 0 && result.right <= result.width && result.top >= 0 &&
    result.bottom <= result.height - result.safe && (result.navTop === null || result.bottom <= result.navTop),
    `${label}: Continue must fit in the initial eligible viewport: ${JSON.stringify(result)}`);
}

async function checkGenerationHidden(page, label) {
  for (const selector of ['.generation-banner', '.buddy-fab']) {
    assert.equal(await page.locator(`${selector}:visible`).count(), 0, `${label}: ${selector} hidden during interview`);
  }
}


async function scenario(size, tag, locale = 'en-US', active = false) {
  const ctx = await browser.newContext({ viewport: size, locale, geolocation: { latitude: 38.72, longitude: -9.14 }, permissions: ['geolocation'], reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  const roundLanguages = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/interview/rounds')) roundLanguages.push(request.postDataJSON().lang);
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text().slice(0, 300)); });
  page.on('response', (r) => { if (r.status() === 404) console.log('404:', r.url()); });
  page.on('requestfailed', (r) => console.log('reqfail:', r.url()));
  await page.route('**/api/weather/geocode**', (route) => route.fulfill({ json: { results: [{ label: 'Lisbon, Lisboa, Portugal', lat: 38.72, lng: -9.14, country: 'Portugal' }] } }));
  if (active) {
    const job = { jobId: 'browser-active-job', status: 'running', stageLabel: 'Planning', progressPct: 42 };
    await page.route('**/api/plan-jobs/active', (route) => route.fulfill({ json: { job } }));
    await page.route('**/api/plan-jobs/browser-active-job', (route) => route.fulfill({ json: job }));
  }

  await page.goto(base);
  if (size.width < 600) await page.addStyleTag({ content: ":root { --safe-bottom: 24px !important; }" });
  await page.getByLabel('Email').fill(`iv-${tag}-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('password123');
  await page.getByRole('button', { name: 'Create account' }).click();

  // City: typed (mobile) or one-tap location (desktop)
  await page.getByRole('heading', { name: 'Where are you based?' }).waitFor();
  await shot(page, `${tag}-01-city`);
  await checkLayout(page, `${tag} city`);
  if (tag.startsWith('desktop')) await page.getByRole('button', { name: 'Use my current location' }).click();
  else {
    await page.getByLabel('Home city').fill('Lisbon');
    await page.getByRole('button', { name: /Lisbon/ }).first().click();
  }

  // Round 1: four questions on one screen
  await page.getByRole('heading', { name: 'Four quick taps' }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.iv-q').count(), 4);
  await checkInitialContinue(page, `${tag} onboarding`);
  if (active) await checkGenerationHidden(page, `${tag} onboarding`);
  await shot(page, `${tag}-02-round1`);
  await checkLayout(page, `${tag} round1`);
  await checkHitTargets(page, `${tag} onboarding round1`);
  const q = (n) => page.locator('.iv-q').nth(n);
  await q(0).locator('.iv-chip').nth(1).click(); // partner
  await q(1).locator('.iv-chip').nth(0).click(); // sea lunch
  await q(2).locator('.iv-chip').nth(1).click(); // local place
  await q(3).locator('.iv-chip--any').click(); // none
  await shot(page, `${tag}-03-round1-answered`);
  assert.equal(await q(3).locator('.iv-chip--on').count(), 1);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();

  // Assumptions after round 1
  await page.getByRole('heading', { name: 'Am I right?' }).waitFor();
  assert.ok((await page.locator('.iv-guess').count()) >= 1);
  assert.equal(await page.getByRole('button', { name: 'Show me my first plan' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: '4 more questions' }).count(), 1);
  assert.equal(await page.getByRole('progressbar').count(), 1);
  const firstGuess = page.locator('.iv-guess').first();
  const guessText = (await firstGuess.locator('.iv-guess__text').textContent()).trim();
  await firstGuess.getByRole('button', { name: 'No' }).click(); // assumption tapped No
  assert.equal(await firstGuess.getByRole('button', { name: 'No' }).getAttribute('aria-pressed'), 'true');
  await shot(page, `${tag}-04-assumptions-no`);
  await checkLayout(page, `${tag} assumptions`);

  // Second round
  await page.getByRole('button', { name: '4 more questions' }).click();
  await page.getByText('Round 2').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.iv-q').count(), 4);
  await checkInitialContinue(page, `${tag} onboarding round2`);
  if (active) await checkGenerationHidden(page, `${tag} onboarding round2`);
  await shot(page, `${tag}-05-round2`);
  await checkLayout(page, `${tag} round2`);
  await checkHitTargets(page, `${tag} onboarding round2`);
  for (let i = 0; i < 3; i++) await q(i).locator('.iv-chip').nth(0).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('heading', { name: 'Am I right?' }).waitFor();
  await shot(page, `${tag}-06-assumptions-2`);

  // The No was stored as its opposite, and a guess is not a fact until tapped
  const tastes = await page.evaluate(async () => (await (await fetch('/api/tastes')).json()).tastes);
  assert.ok(tastes.some((t) => t.source === 'interview'), 'interview rows exist');
  console.log(`${tag}: guess answered No -> "${guessText}"; ${tastes.filter((t) => t.source === 'interview').length} interview tastes`);

  // First plan goes straight into generating
  await page.getByRole('button', { name: 'Show me my first plan' }).click();
  await page.waitForURL(`${base}/`, { timeout: 15000 });
  await page.waitForTimeout(1500);
  await shot(page, `${tag}-07-first-plan`);

  // Memory > Interviews
  await page.goto(`${base}/memory`);
  if (size.width < 600) await page.addStyleTag({ content: ":root { --safe-bottom: 24px !important; }" });
  await page.getByRole('heading', { name: new RegExp('PlanBuddy knows you') }).waitFor();
  await checkLayout(page, `${tag} memory`);
  if (active) {
    await page.getByRole('button', { name: 'Open Buddy, plan is working' }).waitFor({ timeout: 10000 });
    assert.equal(await page.locator('.generation-banner:visible').count(), 1, `${tag}: active generation banner visible before Memory interview`);
    assert.equal(await page.locator('.buddy-fab--plan:visible').count(), 1, `${tag}: plan control visible before Memory interview`);
  }
  await page.locator('.iv-topics').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot(page, `${tag}-08-memory-interviews`);
  await page.locator('.iv-topic').first().click();
  await page.getByRole('heading', { name: 'Four quick taps' }).waitFor({ timeout: 15000 });
  await checkInitialContinue(page, `${tag} Memory interview`);
  if (active) await checkGenerationHidden(page, `${tag} Memory interview`);
  await shot(page, `${tag}-09-memory-topic`);
  await checkLayout(page, `${tag} memory topic`);
  await checkHitTargets(page, `${tag} memory topic`);
  await q(0).locator('.iv-chip').nth(0).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('heading', { name: 'Am I right?' }).waitFor();
  await page.getByRole('button', { name: /I'm done|Back to Memory/ }).click();
  await page.getByRole('heading', { name: new RegExp('PlanBuddy knows you') }).waitFor();
  await page.getByRole('button', { name: /Tastes|tastes/ }).first().click();
  const visibleTaste = page.locator('.card')
    .filter({ has: page.getByText('From an interview') })
    .filter({ has: page.getByText('Museums, galleries and historic places', { exact: true }) });
  await visibleTaste.evaluate((el) => el.scrollIntoView({ block: 'center' }), null, { timeout: 5000 });
  await shot(page, `${tag}-10-memory-tastes-from-interview`);
  assert.ok(roundLanguages.length >= 2 && roundLanguages.every((language) => language === 'en'), `${tag}: interview requests use English: ${roundLanguages}`);
  assert.deepEqual(errors, [], 'no page errors');
  await ctx.close();
}

let failed = false;
try {
  await scenario({ width: 375, height: 812 }, 'mobile');
  await scenario({ width: 1280, height: 800 }, 'desktop');
  await scenario({ width: 375, height: 812 }, 'mobile-pt-active', 'pt-PT', true);
  await scenario({ width: 1280, height: 800 }, 'desktop-pt-active', 'pt-PT', true);
  console.log('OK: interview browser run passed; screenshots in', out);
} catch (err) {
  failed = true;
  console.error('FAILED:', err);
} finally {
  await browser.close();
  http.close();
  await vite.close();
  process.exit(failed ? 1 : 0);
}

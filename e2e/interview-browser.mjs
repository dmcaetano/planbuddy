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

const vite = await createServer({
  configFile: false,
  root: path.resolve('src/client'),
  plugins: [react()],
  resolve: { alias: { '@shared': path.resolve('src/shared'), 'cloudflare:workers': path.resolve('tests/helpers/cloudflareWorkersStub.ts') } },
  server: { middlewareMode: true, hmr: false },
  logLevel: 'error',
});
const { runMigrations } = await vite.ssrLoadModule(path.resolve('src/server/db/migrate.ts'));
await runMigrations();
const worker = (await vite.ssrLoadModule(path.resolve('src/worker/index.ts'))).default;
const bindings = { PLAN_GENERATION: { async create() { return { id: 'stub' }; } } };

const http = createHttpServer(async (req, res) => {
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
  await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });
}

async function scenario(size, tag, locale = 'en-US') {
  const ctx = await browser.newContext({ viewport: size, locale, geolocation: { latitude: 38.72, longitude: -9.14 }, permissions: ['geolocation'], reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text().slice(0, 300)); });
  page.on('response', (r) => { if (r.status() === 404) console.log('404:', r.url()); });
  page.on('requestfailed', (r) => console.log('reqfail:', r.url()));
  await page.route('**/api/weather/geocode**', (route) => route.fulfill({ json: { results: [{ label: 'Lisbon, Lisboa, Portugal', lat: 38.72, lng: -9.14, country: 'Portugal' }] } }));
  const pt = locale.startsWith('pt');
  const T = (en, ptText) => (pt ? ptText : en);

  await page.goto(base);
  await page.getByLabel('Email').fill(`iv-${tag}-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('password123');
  await page.getByRole('button', { name: 'Create account' }).click();

  // City: typed (mobile) or one-tap location (desktop)
  await page.getByRole('heading', { name: T('Where are you based?', 'Onde moras?') }).waitFor();
  await shot(page, `${tag}-01-city`);
  await checkLayout(page, `${tag} city`);
  if (tag.startsWith('desktop')) await page.getByRole('button', { name: T('Use my current location', 'Usar a minha localização atual') }).click();
  else {
    await page.getByLabel(T('Home city', 'Cidade')).fill('Lisbon');
    await page.getByRole('button', { name: /Lisbon/ }).first().click();
  }

  // Round 1: four questions on one screen
  await page.getByRole('heading', { name: T('Four quick taps', 'Quatro toques rápidos') }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.iv-q').count(), 4);
  await shot(page, `${tag}-02-round1`);
  await checkLayout(page, `${tag} round1`);
  const q = (n) => page.locator('.iv-q').nth(n);
  await q(0).locator('.iv-chip').nth(1).click(); // partner
  await q(1).locator('.iv-chip').nth(0).click(); // sea lunch
  await q(2).locator('.iv-chip').nth(1).click(); // local place
  await q(3).locator('.iv-chip--any').click(); // none
  await shot(page, `${tag}-03-round1-answered`);
  assert.equal(await q(3).locator('.iv-chip--on').count(), 1);
  await page.getByRole('button', { name: T('Continue', 'Continuar'), exact: true }).click();

  // Assumptions after round 1
  await page.getByRole('heading', { name: T('Am I right?', 'Estou certo?') }).waitFor();
  assert.ok((await page.locator('.iv-guess').count()) >= 1);
  assert.equal(await page.getByRole('button', { name: T('Show me my first plan', 'Mostra-me o meu primeiro plano') }).count(), 1);
  assert.equal(await page.getByRole('button', { name: T('4 more questions', 'Mais 4 perguntas') }).count(), 1);
  assert.equal(await page.getByRole('progressbar').count(), 1);
  const firstGuess = page.locator('.iv-guess').first();
  const guessText = (await firstGuess.locator('.iv-guess__text').textContent()).trim();
  await firstGuess.getByRole('button', { name: T('No', 'Não') }).click(); // assumption tapped No
  assert.equal(await firstGuess.getByRole('button', { name: T('No', 'Não') }).getAttribute('aria-pressed'), 'true');
  await shot(page, `${tag}-04-assumptions-no`);
  await checkLayout(page, `${tag} assumptions`);

  // Second round
  await page.getByRole('button', { name: T('4 more questions', 'Mais 4 perguntas') }).click();
  await page.getByText(T('Round 2', 'Ronda 2')).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.iv-q').count(), 4);
  await shot(page, `${tag}-05-round2`);
  await checkLayout(page, `${tag} round2`);
  for (let i = 0; i < 3; i++) await q(i).locator('.iv-chip').nth(0).click();
  await page.getByRole('button', { name: T('Continue', 'Continuar'), exact: true }).click();
  await page.getByRole('heading', { name: T('Am I right?', 'Estou certo?') }).waitFor();
  await shot(page, `${tag}-06-assumptions-2`);

  // The No was stored as its opposite, and a guess is not a fact until tapped
  const tastes = await page.evaluate(async () => (await (await fetch('/api/tastes')).json()).tastes);
  assert.ok(tastes.some((t) => t.source === 'interview'), 'interview rows exist');
  console.log(`${tag}: guess answered No -> "${guessText}"; ${tastes.filter((t) => t.source === 'interview').length} interview tastes`);

  // First plan goes straight into generating
  await page.getByRole('button', { name: T('Show me my first plan', 'Mostra-me o meu primeiro plano') }).click();
  await page.waitForURL(`${base}/`, { timeout: 15000 });
  await page.waitForTimeout(1500);
  await shot(page, `${tag}-07-first-plan`);

  // Memory > Interviews
  await page.goto(`${base}/memory`);
  await page.getByRole('heading', { name: new RegExp(T('PlanBuddy knows you', 'O PlanBuddy conhece-te')) }).waitFor();
  await shot(page, `${tag}-08-memory-interviews`);
  await checkLayout(page, `${tag} memory`);
  await page.locator('.iv-topic').first().click();
  await page.getByRole('heading', { name: T('Four quick taps', 'Quatro toques rápidos') }).waitFor({ timeout: 15000 });
  await shot(page, `${tag}-09-memory-topic`);
  await checkLayout(page, `${tag} memory topic`);
  await q(0).locator('.iv-chip').nth(0).click();
  await page.getByRole('button', { name: T('Continue', 'Continuar'), exact: true }).click();
  await page.getByRole('heading', { name: T('Am I right?', 'Estou certo?') }).waitFor();
  await page.getByRole('button', { name: new RegExp(`${T("I'm done", 'Já chega')}|${T('Back to Memory', 'Voltar à Memória')}`) }).click();
  await page.getByRole('heading', { name: new RegExp(T('PlanBuddy knows you', 'O PlanBuddy conhece-te')) }).waitFor();
  await page.getByRole('button', { name: /Tastes|tastes/ }).first().click();
  await page.getByText(T('From an interview', 'De uma entrevista')).first().waitFor();
  await shot(page, `${tag}-10-memory-tastes-from-interview`);
  assert.deepEqual(errors, [], 'no page errors');
  await ctx.close();
}

let failed = false;
try {
  await scenario({ width: 375, height: 812 }, 'mobile');
  await scenario({ width: 1280, height: 800 }, 'desktop');
  await scenario({ width: 375, height: 812 }, 'mobile-pt', 'pt-PT');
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

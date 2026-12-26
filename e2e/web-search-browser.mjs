// Run with node e2e/web-search-browser.mjs. Vite listens on an ephemeral loopback port.
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer as createHttpServer } from 'node:http';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const session = { id: 's1', status: 'active' };
const message = (id, role, content, sources) => ({ id, role, content, sources, sessionId: 's1', createdAt: new Date().toISOString() });
let finishSearch;
const server = await createServer({ configFile: false, root: path.resolve('src/client'), plugins: [react()], resolve: { alias: { '@shared': path.resolve('src/shared') } }, server: { middlewareMode: true, hmr: false } });
const http = createHttpServer((req, res) => {
  if (req.url?.startsWith('/api/') && req.url.endsWith('/messages') && req.method === 'POST') {
    assert.equal(req.headers.accept, 'application/x-ndjson');
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
    res.write(JSON.stringify({ type: 'searching' }) + '\n');
    finishSearch = () => {
      const answer = { session, userMessage: message('u', 'user', 'Look it up'), assistantMessage: message('a', 'assistant', 'A sourced answer', [{ title: 'A very long source title '.repeat(15), url: 'https://example.org/source' }, { title: 'Unsafe', url: 'javascript:alert(1)' }]), memoryUpdates: [], specUpdate: null, actionProposal: { id: 'proposal-1', actions: [{ type: 'add_taste', text: 'Outdoor walks', polarity: 'love' }] } };
      res.end(JSON.stringify({ type: 'result', result: answer }) + '\n');
    };
    return;
  }
  server.middlewares(req, res);
});
await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
const port = http.address().port;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
const screenshots = '/tmp/planbuddy-web-search';
await mkdir(screenshots, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
  await page.route('**/api/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (/\.(ts|tsx)$/.test(pathname) || pathname.endsWith('/messages')) return route.continue();
    if (pathname === '/api/auth/me') return route.fulfill({ json: { user: { id: 'u1', homeBaseLabel: 'Lisbon' } } });
    if (pathname === '/api/chat/session') return route.fulfill({ json: { session, messages: [message('old', 'assistant', 'Previous answer', [{ title: 'Earlier source', url: 'https://example.org/history' }])] } });
    if (pathname === '/api/chat/confirm-action') {
      assert.equal(route.request().postDataJSON().proposalId, 'proposal-1');
      return route.fulfill({ json: { applied: [{ label: 'Loves: Outdoor walks', undo: { method: 'DELETE', path: '/tastes/t1' } }], failed: [], user: null, planRequest: null } });
    }
    if (pathname === '/api/tastes/t1') return route.fulfill({ json: {} });
    return route.fulfill({ json: {} });
  });
  page.on('pageerror', error => console.error('Browser error:', error.message));
  await page.goto(`http://127.0.0.1:${port}/chat`);
  await page.getByText('Earlier source').first().waitFor();
  async function completeSearch(container) {
    await container.getByText('Searching the web…').waitFor({ state: 'visible' });
    assert.equal(await container.getByText('A sourced answer').count(), 0);
    assert.ok(finishSearch, 'mock backend received the search');
    const finish = finishSearch; finishSearch = undefined; finish();
    await container.getByText('A sourced answer').waitFor();
    assert.equal(await container.locator('a[href="https://example.org/source"]').count(), 1);
    assert.equal(await container.getByText('Unsafe', { exact: true }).count(), 0);
    await container.getByRole('group', { name: 'Confirm proposed changes' }).waitFor();
    assert.ok(await container.getByText(/Add preference/).count());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'page overflows');
  }
  await page.getByLabel('Message', { exact: true }).fill('Look it up');
  await page.getByLabel('Message', { exact: true }).press('Enter');
  await completeSearch(page.locator('.chat-page'));
  await page.screenshot({ path: `${screenshots}/chat-390.png` });
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.getByText('Loves: Outdoor walks').waitFor();
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByText('Undone').waitFor();
  await page.getByRole('button', { name: 'Open Buddy', exact: true }).click();
  await page.getByLabel('Talk to Buddy', { exact: true }).fill('Look it up');
  await page.getByRole('button', { name: 'Send message' }).click();
  await completeSearch(page.locator('.buddy-thread'));
  await page.screenshot({ path: `${screenshots}/dock-390.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: `${screenshots}/dock-desktop.png` });
  console.log(`Chat and dock: searching before result, safe sources, confirmation and undo passed; screenshots: ${screenshots}`);
} finally { await browser.close(); await server.close(); await new Promise(resolve => http.close(resolve)); }

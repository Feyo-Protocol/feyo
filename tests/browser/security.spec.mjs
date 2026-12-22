import { test, expect } from '@playwright/test';

test('production pages hydrate under a fresh CSP and reject unlisted connections', async ({ page }) => {
  await page.addInitScript(() => {
    window.violations = [];
    document.addEventListener('securitypolicyviolation', event => window.violations.push(event.effectiveDirective));
  });
  const nonces = new Set();
  for (const path of ['/', '/app', '/app/requests', '/docs/payments']) {
    const response = await page.goto(path, { waitUntil: 'networkidle' });
    expect(response.ok()).toBeTruthy();
    const headers = response.headers();
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['permissions-policy']).toContain('clipboard-write=(self)');
    const policy = headers['content-security-policy'];
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/script-src[^;]*unsafe-(inline|eval)/);
    const nonce = await page.locator('script[nonce]').first().evaluate(el => el.nonce);
    expect(policy).toContain(`'nonce-${nonce}'`);
    nonces.add(nonce);
    expect(await page.evaluate(() => window.violations)).toEqual([]);
  }
  expect(nonces.size).toBe(4);
  let sent = false;
  await page.route('https://blocked.invalid/**', route => { sent = true; return route.abort(); });
  await page.evaluate(() => fetch('https://blocked.invalid/').catch(() => null));
  await expect.poll(() => page.evaluate(() => window.violations)).toEqual(['connect-src']);
  expect(sent).toBe(false);
});

test('arbitrary HTTPS federation reads are confined to the explicit workspace entry routes', async ({ request }) => {
  for (const path of ['/', '/docs/stellar', '/app', '/app/requests']) {
    const response = await request.get(path);
    const connect = response.headers()['content-security-policy'].split(';').find(part => part.trim().startsWith('connect-src'));
    expect(connect.split(/\s+/).includes('https:')).toBe(path === '/app' || path === '/app/requests');
    expect(connect).not.toContain('http:');
  }
});

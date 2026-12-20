// Run against a disposable screenshots seed in Threads view. Escape discards each edit.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = new URL(process.argv[2]);
assert.equal(origin.hostname, '127.0.0.1', 'Use a loopback test instance');
const id = '0193f6a0-5b1e-7c2d-9e3f-4a5b6c7d8e9f'; // scripts/screenshots.mjs demo session
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
try {
  for (const action of ['context menu', 'double-click']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(new URL(`/?session=${id}`, origin).href, { waitUntil: 'domcontentloaded' });
    const row = page.locator(`[data-sidebar-threads] [data-session-row="${id}"]`);
    const title = row.locator('button:has(.truncate)').first();
    await title.waitFor();
    if (action === 'context menu') {
      await title.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    } else {
      await title.dblclick();
    }
    const input = row.locator('[data-session-rename-form] input');
    await input.waitFor({ timeout: 1500 });
    assert.ok(await input.evaluate((element) => document.activeElement === element), `${action}: editor lost focus`);
    await input.press('Escape');
    await input.waitFor({ state: 'hidden', timeout: 1500 });
    console.log(`${action}: editor opened, received focus, and closed on Escape`);
    await page.close();
  }
} finally {
  await browser.close();
}

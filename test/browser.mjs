import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const server = spawn(process.execPath, ['src/server.mjs'], {
  env: { ...process.env, PORT: '4312', OPENAI_API_KEY: '' }, stdio: ['ignore','pipe','inherit'],
});
let browser;
try {
  await once(server.stdout, 'data', { signal: AbortSignal.timeout(15000) });
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:4312/workspace?analysis=demo');
  const utils = page.locator('[data-node="group:src/utils"]');
  await utils.hover();
  assert.ok(await page.locator('.graph-edge.traced').count() > 0);
  await page.mouse.move(0, 0);
  await utils.focus();
  assert.ok(await page.locator('.graph-edge.traced').count() > 0);
  await utils.click();
  await page.locator('[data-action="expand-module"]').click();
  await page.locator('[data-node="src/utils/currency.ts"]').click();
  await page.locator('[data-detail="trace"]').click();
  await page.locator('.mentor-row').filter({ hasText: 'normalizeCurrency' }).click();
  await page.getByText('Direct call', { exact: true }).first().waitFor();
  await page.locator('.mentor [data-source="test/currency.test.mjs"]').first().click();
  await page.locator('.source-preview .line-highlight').waitFor();
  await page.locator('[data-action="close-dialog"]').click();
  await page.getByText('Test this change', { exact: true }).click();
  await page.fill('[name=intent]', 'Whitespace-only currency codes should return USD');
  await page.fill('[name=args]', '["   "]');
  await page.fill('[name=result]', '"USD"');
  await page.click('#manual');
  await page.fill('[name=name]', 'blank currency defaults to USD');
  await page.click('#approve');
  assert.equal(await page.locator('#output code').innerText(), 'test/currency.change.test.mjs');
  const download = page.waitForEvent('download');
  await page.click('#download-test');
  const file = await download;
  assert.equal(file.suggestedFilename(), 'currency.change.test.mjs');
  const code = await readFile(await file.path(), 'utf8');
  assert.match(code, /blank currency defaults to USD/);
  assert.match(code, /normalizeCurrency/);
  await page.goto('http://127.0.0.1:4312/');
  await page.locator('.tour a[href$="#functions"]').click();
  await page.fill('#graph-search', 'normalizeCurrency');
  await page.locator('.function-result').filter({ hasText: 'normalizeCurrency' }).click();
  await page.locator('[data-action="draft-test"]').waitFor();
  assert.equal(new URL(page.url()).hash, '#architecture');
  await page.setViewportSize({ width: 360, height: 760 });
  await page.locator('[data-nav="files"]').click();
  await page.locator('.impact-toggle').click();
  const rows = page.locator('#file-rows tr');
  assert.ok(await rows.count() > 0);
  assert.equal(await rows.count(), await rows.locator('.table-impact').count());
  await page.locator('[data-nav="graph"]').click();
  assert.ok(await page.locator('#graph-search').evaluate(input => input.clientWidth > 200));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log('Verified diagram → function → source evidence → edited Node test download');
} finally {
  await browser?.close();
  server.kill();
}

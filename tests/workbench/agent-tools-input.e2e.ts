import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
let server: ChildProcess;
test.beforeAll(async () => {
  server = spawn(process.execPath, ['tests/workbench/fixtures/agent-tools/server.mjs'], { cwd: process.cwd(), stdio: 'pipe' });
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch('http://127.0.0.1:28634/tests/workbench/fixtures/agent-tools/index.html?token=agent-tools')).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Agent tools fixture did not start');
});
test.afterAll(async () => { if (server && !server.killed) { server.kill(); await once(server, 'exit'); } });
test.beforeEach(async ({ page }) => { await page.goto('http://127.0.0.1:28634/tests/workbench/fixtures/agent-tools/index.html?token=agent-tools'); await expect(page.locator('.si-input')).toBeVisible(); });
test('task actions are separate keyboard controls', async ({ page }) => {
  await expect(page.locator('button button')).toHaveCount(0);
  await page.getByRole('button', { name: 'Stop task' }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Stop task' })).toBeFocused();
});
test('narrow task panel contains long task titles', async ({ page }) => {
  const size = await page.locator('#tasks').evaluate((el) => ({ width: el.clientWidth, scroll: el.scrollWidth }));
  expect(size.scroll).toBeLessThanOrEqual(size.width);
});
test('failed subagent follow-up preserves draft', async ({ page }) => {
  await page.locator('.si-input').fill('important message');
  await page.locator('.si-send-btn').click();
  await expect(page.locator('.si-input')).toBeEnabled();
  await expect(page.locator('.si-input')).toHaveValue('important message');
});
test('composing Enter does not submit subagent follow-up', async ({ page }) => {
  await page.locator('.si-input').fill('composing');
  await page.locator('.si-input').dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(page.locator('.si-input')).toHaveValue('composing');
  expect(await page.evaluate(() => (window as any).sendCount ?? 0)).toBe(0);
});

import { test, expect } from '@playwright/test';
import { startFixtureServer, type FixtureServer } from './fixtures/start-fixture-server';

let fixtureServer: FixtureServer | undefined;
test.beforeAll(async () => {
  fixtureServer = await startFixtureServer({
    fixture: 'agent-tools',
    resolveId: (id, importer, mock) =>
      importer?.includes('packages/kimi-swarm/src/ui/') &&
      (id.startsWith('@harness/') || id.includes('/service.ts') || id.includes('/tabs/'))
        ? mock
        : undefined,
  });
});
test.afterAll(async () => { await fixtureServer?.close(); });
test.beforeEach(async ({ page }) => { await page.goto(fixtureServer!.url); await expect(page.locator('.si-input')).toBeVisible(); });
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

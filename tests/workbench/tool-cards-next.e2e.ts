import { test, expect } from '@playwright/test';
import { startFixtureServer, type FixtureServer } from './fixtures/start-fixture-server';

const verify = expect.configure({ timeout: 1800 });
const mocked = new Set([
  '@harness/ui-di',
  '@harness/ui-notifications',
  '@harness/ui-tabs',
  '@harness/chat-transcript/ui',
  '@harness/llm',
  '@harness/ui-markdown',
]);
let fixtureServer: FixtureServer | undefined;
test.beforeAll(async () => {
  fixtureServer = await startFixtureServer({
    fixture: 'tool-cards-next',
    unocss: true,
    resolveId: (id, importer, mock) =>
      importer?.includes('packages/kimi-swarm/src/ui/') &&
      (mocked.has(id) || id.includes('/service.ts') || id.includes('/tabs/'))
        ? mock
        : undefined,
  });
});
test.afterAll(async () => { await fixtureServer?.close(); });
test.beforeEach(async ({ page }) => { await page.goto(fixtureServer!.url); await expect(page.locator('.si-input')).toBeVisible(); });
test('empty writes expose their empty file preview and copy the empty content', async ({ page }) => {
  await page.locator('#empty-write .tl-head').click();
  await verify(page.locator('#empty-write .tl-head')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#empty-write .tool-output')).toHaveText('Empty file');
  const copyBtn = page.getByRole('button', { name: 'Copy file content', exact: true });
  await copyBtn.click();
  expect(await page.evaluate(() => (window as any).fixture.copied.value)).toBe('');
  await verify(page.getByRole('button', { name: 'File content copied', exact: true }).locator('.i-codicon-check')).toBeVisible();
  await expect(copyBtn.locator('.i-codicon-copy')).toBeVisible({ timeout: 2500 });
});
test('opening existing running bash output follows the latest line', async ({ page }) => {
  await page.locator('#bash .tl-head').click();
  await page.waitForTimeout(180);
  const remaining = await page.locator('#bash .tool-output').evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
  expect(remaining).toBeLessThanOrEqual(8);
});
test('subagent completion during a history request still loads the final transcript', async ({ page }) => {
  await page.evaluate(() => {
    const fixture = (window as any).fixture;
    fixture.session.agents.value.agent.phase = 'completed';
    fixture.finishFirstLoad();
  });
  await page.waitForTimeout(200);
  await verify(page.locator('#inspector .history-message')).toHaveText('Final review: all changes verified');
});
test('long inspector profile names stay clear of toolbar actions at narrow widths', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('main').evaluate(el => { el.style.display = 'block'; });
  await page.locator('#inspector').evaluate(el => { el.style.width = '340px'; });
  await page.evaluate(() => { (window as any).fixture.session.agents.value.agent.profileName = 'reviewprofile'.repeat(24); });
  const profile = await page.locator('.si-badge').boundingBox();
  const actions = await page.locator('.si-actions').boundingBox();
  expect(profile!.x + profile!.width).toBeLessThanOrEqual(actions!.x);
  expect(await page.locator('#inspector').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});
test('an unavailable subagent snapshot does not report successful completion', async ({ page }) => {
  await page.evaluate(() => { (window as any).fixture.session.agents.value = {}; });
  await verify(page.locator('.si-status')).toHaveText('unavailable');
});
test('swarm setup failures retain the tool error when argument items exist', async ({ page }) => {
  await verify(page.locator('#swarm')).toContainText('Requested subagent profile does not exist: reviewer');
});

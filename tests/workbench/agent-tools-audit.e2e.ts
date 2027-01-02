import { test, expect } from '@playwright/test';
import { startFixtureServer, type FixtureServer } from './fixtures/start-fixture-server';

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
    fixture: 'agent-tools-audit',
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
test('successful empty reads still offer a file preview', async ({ page }) => {
  const read = page.locator('#empty .tl-head');
  await read.click();
  await expect(read).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#empty .tool-output')).toHaveText('Empty file');
  await expect(page.locator('#empty .tl-body')).toHaveClass(/open/);
});
test('long subagent metadata keeps inspector and background actions in the card', async ({ page }) => {
  const card = await page.locator('#single .single-agent-card').boundingBox();
  const action = await page.locator('#single button[title="Open subagent inspector"]').boundingBox();
  expect(action!.x + action!.width).toBeLessThanOrEqual(card!.x + card!.width);
});
test('long inspector header values stay within its panel', async ({ page }) => {
  await page.evaluate(() => { const session = (window as any).fixture.session; session.agents.value['agent-1'].description = 'longdescription'.repeat(30); });
  const sizes = await page.locator('#inspector').evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth }));
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.width);
});
test('narrow swarm members fit without clipping the inspector target', async ({ page }) => {
  const grid = await page.locator('.swarm-grid').boundingBox();
  const cell = await page.locator('.swarm-cell').boundingBox();
  expect(cell!.x + cell!.width).toBeLessThanOrEqual(grid!.x + grid!.width);
});
test('running task and agent durations advance while idle', async ({ page }) => {
  const before = Number((await page.locator('.kt-row-sub').innerText()).match(/(\d+)s/)![1]);
  const agentBefore = Number((await page.locator('.sa-meta').innerText()).match(/(\d+)s/)![1]);
  const inspectorBefore = Number((await page.locator('.si-meta').innerText()).match(/(\d+)s/)![1]);
  await page.waitForTimeout(2100);
  expect(Number((await page.locator('.kt-row-sub').innerText()).match(/(\d+)s/)![1])).toBeGreaterThan(before);
  expect(Number((await page.locator('.sa-meta').innerText()).match(/(\d+)s/)![1])).toBeGreaterThan(agentBefore);
  expect(Number((await page.locator('.si-meta').innerText()).match(/(\d+)s/)![1])).toBeGreaterThan(inspectorBefore);
});
test('failed task stop and background actions show an actionable failure', async ({ page }) => {
  await page.getByRole('button', { name: 'Stop task', exact: true }).click();
  await expect(page.locator('#notices')).toContainText('Task stop failed');
  await page.locator('#single button[title^="Move to background"]').click();
  await expect(page.locator('#notices')).toContainText('Background action failed');
  await page.getByRole('button', { name: 'Stop subagent', exact: true }).click();
  await expect(page.locator('#notices')).toContainText('Agent stop failed');
});
test('a rejected follow-up keeps the draft available for retry', async ({ page }) => {
  await page.locator('.si-input').fill('Please review the final diff');
  await page.locator('.si-send-btn').click();
  await expect(page.locator('.si-input')).toHaveValue('Please review the final diff');
  await expect(page.locator('#notices')).toContainText('Failed to send message');
});

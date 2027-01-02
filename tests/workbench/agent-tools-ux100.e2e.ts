import { test, expect } from '@playwright/test';
import { startFixtureServer, type FixtureServer } from './fixtures/start-fixture-server';

const verify = expect.configure({ timeout: 1600 });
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
    fixture: 'agent-tools-ux100',
    unocss: true,
    resolveId: (id, importer, mock) =>
      (importer?.includes('packages/kimi-swarm/src/ui/') ||
        importer?.includes('packages/kimi-tower/src/ui/')) &&
      (mocked.has(id) || id.includes('/service.ts') || id.includes('/tabs/'))
        ? mock
        : undefined,
  });
});
test.afterAll(async () => { await fixtureServer?.close(); });
test.beforeEach(async ({ page }) => { await page.goto(fixtureServer!.url); await expect(page.locator('.si-input')).toBeVisible(); });
test('subagent live tool results can expand and copy their output', async ({ page }) => {
  await page.locator('#inspector .tl-head').click();
  await verify(page.locator('#inspector .tool-output')).toBeVisible();
  const copyBtn = page.getByRole('button', { name: 'Copy output', exact: true });
  await copyBtn.click();
  await verify(page.getByLabel('Copied output')).toContainText('found a missing return value');
  await verify(page.getByRole('button', { name: 'Output copied', exact: true }).locator('.i-codicon-check')).toBeVisible();
  await expect(copyBtn.locator('.i-codicon-copy')).toBeVisible({ timeout: 2500 });
  const idChip = page.getByRole('button', { name: 'Copy agent_id', exact: true });
  await idChip.click();
  await verify(page.getByRole('button', { name: 'agent_id copied', exact: true }).locator('.i-codicon-check')).toBeVisible();
  await expect(idChip.locator('.i-codicon-copy')).toBeVisible({ timeout: 2500 });
  expect(await page.evaluate(() => (window as any).fixture.notices.value.filter((n: string) => n.includes('Copied')))).toEqual([]);
});
test('terminal subagent snapshots stop spinning and retain failure details', async ({ page }) => {
  expect(await page.locator('#terminal .single-agent-card').getAttribute('class')).not.toContain('running');
  await expect(page.locator('#terminal')).toContainText('Model request failed');
  await expect(page.locator('#terminal .sa-head .sa-spin')).toHaveCount(0);
  await expect(page.locator('#terminal button[title^="Move to background"]')).toHaveCount(0);
});
test('long profiles keep the terminal phase within the single-agent card', async ({ page }) => {
  const card = await page.locator('#long-profile .single-agent-card').boundingBox();
  const phase = await page.locator('#long-profile .sa-phase').boundingBox();
  expect(phase!.x + phase!.width).toBeLessThanOrEqual(card!.x + card!.width);
});
test('long swarm model names keep the heading visible', async ({ page }) => {
  const card = await page.locator('#swarm-model .swarm-card').boundingBox();
  const model = await page.locator('#swarm-model .swarm-model').boundingBox();
  const title = await page.locator('#swarm-model .swarm-title').boundingBox();
  expect(model!.x).toBeGreaterThanOrEqual(card!.x);
  expect(model!.x + model!.width).toBeLessThanOrEqual(card!.x + card!.width);
  expect(title!.x + title!.width <= model!.x || title!.y + title!.height <= model!.y).toBe(true);
  expect(title!.x + title!.width).toBeLessThanOrEqual(card!.x + card!.width);
});
test('compact swarm members expose their failure reason', async ({ page }) => {
  await verify(page.locator('#compact .swarm-cell').first()).toHaveAttribute('title', /Permission denied while reading report.ts/);
});
test('swarm inspector targets retain button semantics', async ({ page }) => {
  expect(await page.locator('#compact').getByRole('button').count()).toBe(33);
});
test('edit diff previews preserve indentation and distinguish additions from removals', async ({ page }) => {
  await page.locator('#diff .tl-head').click();
  const styles = await page.locator('#diff .td-line').evaluateAll(lines => lines.map(line => ({ whiteSpace: getComputedStyle(line).whiteSpace, color: getComputedStyle(line).color })));
  expect(['pre', 'pre-wrap', 'break-spaces']).toContain(styles[1]!.whiteSpace);
  expect(styles[1]!.color).not.toBe(styles[2]!.color);
});
test('successful follow-ups return keyboard focus to the input', async ({ page }) => {
  const input = page.locator('.si-input');
  await input.fill('Please inspect the return value');
  await input.press('Enter');
  await expect(page.getByLabel('Sent messages')).toHaveText('1');
  await verify(input).toBeFocused();
});
test('active-task empty state describes the filter', async ({ page }) => {
  await page.locator('#tasks .kt-tab').nth(1).click();
  await verify(page.locator('#tasks .kt-empty')).toHaveText('No active tasks in this session.');
});
test('task prompt disclosure exposes its expanded state', async ({ page }) => {
  const prompt = page.locator('.si-prompt-head');
  await prompt.click();
  await verify(prompt).toHaveAttribute('aria-expanded', 'true');
  const id = await prompt.getAttribute('aria-controls');
  expect(id).toBeTruthy();
  await expect(page.locator(`[id="${id}"]`)).toBeVisible();
});
test('swarm and tower mode badges report rejected actions', async ({ page }) => {
  await page.locator('#badges button[title^="Swarm mode"]').click();
  await page.locator('#badges button[title^="Tower mode"]').click();
  await page.locator('#badges button[title^="Move running foreground"]').click();
  await page.waitForTimeout(100);
  await verify(page.locator('#badges [role="log"]')).toContainText('Swarm mode exit failed');
  await verify(page.locator('#badges [role="log"]')).toContainText('Tower mode exit failed');
  await verify(page.locator('#badges [role="log"]')).toContainText('Background action failed');
});
test('agent and swarm headings fit both wide and narrow containers', async ({ page }) => {
  await page.locator('main').evaluate(el => { el.style.display = 'block'; });
  for (const width of [760, 220]) {
    for (const selector of ['#long-profile', '#swarm-model']) {
      await page.locator(selector).evaluate((el, width) => { el.style.width = `${width}px`; }, width);
    }
    for (const selector of ['#long-profile .sa-phase', '#swarm-model .swarm-model', '#swarm-model .swarm-title']) {
      const inside = await page.locator(selector).evaluate(el => { const child = el.getBoundingClientRect(); const card = el.closest('.single-agent-card, .swarm-card')!.getBoundingClientRect(); return child.left >= card.left && child.right <= card.right; });
      expect(inside).toBe(true);
    }
  }
});

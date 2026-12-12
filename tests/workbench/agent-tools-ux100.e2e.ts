import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
const url = 'http://127.0.0.1:5385/tests/workbench/fixtures/agent-tools-ux100/index.html?token=agent-tools-ux100';
const verify = expect.configure({ timeout: 1600 });
let server: ChildProcess;
async function capture(page: any, issue: string, selector: string) {
  const dir = 'temp/artifacts/web-ux-dec08/ux100-toolcards';
  await mkdir(dir, { recursive: true });
  await page.locator(selector).screenshot({ path: `${dir}/${issue}-${process.env.AUDIT_EVIDENCE ?? 'after'}.png` });
  const state = await page.locator(selector).evaluate((el: HTMLElement) => ({
    text: el.innerText,
    width: el.clientWidth,
    scrollWidth: el.scrollWidth,
    focused: el.contains(document.activeElement) ? document.activeElement?.getAttribute('class') : null,
    buttons: Array.from(el.querySelectorAll('button')).map(button => ({ text: button.innerText, role: button.getAttribute('role'), title: button.title, label: button.getAttribute('aria-label'), expanded: button.getAttribute('aria-expanded') })),
  }));
  await writeFile(`${dir}/${issue}-${process.env.AUDIT_EVIDENCE ?? 'after'}.json`, JSON.stringify(state, null, 2));
}
test.beforeAll(async () => {
  server = spawn(process.execPath, ['tests/workbench/fixtures/agent-tools-ux100/server.mjs'], { cwd: process.cwd(), stdio: 'pipe' });
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('Toolcards fixture did not start');
});
test.afterAll(async () => { if (server && !server.killed) { server.kill(); await once(server, 'exit'); } });
test.beforeEach(async ({ page }) => { await page.goto(url); await expect(page.locator('.si-input')).toBeVisible(); });
test('subagent live tool results can expand and copy their output', async ({ page }) => {
  await page.locator('#inspector .tl-head').click();
  await capture(page, 'live-output', '#inspector');
  await verify(page.locator('#inspector .tool-output')).toBeVisible();
  await page.getByRole('button', { name: 'Copy output', exact: true }).click();
  await verify(page.getByLabel('Copied output')).toContainText('found a missing return value');
});
test('terminal subagent snapshots stop spinning and retain failure details', async ({ page }) => {
  await capture(page, 'terminal-agent', '#terminal');
  expect(await page.locator('#terminal .single-agent-card').getAttribute('class')).not.toContain('running');
  await expect(page.locator('#terminal')).toContainText('Model request failed');
  await expect(page.locator('#terminal .sa-head .sa-spin')).toHaveCount(0);
  await expect(page.locator('#terminal button[title^="Move to background"]')).toHaveCount(0);
});
test('long profiles keep the terminal phase within the single-agent card', async ({ page }) => {
  await capture(page, 'profile-name', '#long-profile');
  const card = await page.locator('#long-profile .single-agent-card').boundingBox();
  const phase = await page.locator('#long-profile .sa-phase').boundingBox();
  expect(phase!.x + phase!.width).toBeLessThanOrEqual(card!.x + card!.width);
});
test('long swarm model names keep the heading visible', async ({ page }) => {
  await capture(page, 'swarm-model', '#swarm-model');
  const card = await page.locator('#swarm-model .swarm-card').boundingBox();
  const model = await page.locator('#swarm-model .swarm-model').boundingBox();
  const title = await page.locator('#swarm-model .swarm-title').boundingBox();
  expect(model!.x).toBeGreaterThanOrEqual(card!.x);
  expect(model!.x + model!.width).toBeLessThanOrEqual(card!.x + card!.width);
  expect(title!.x + title!.width <= model!.x || title!.y + title!.height <= model!.y).toBe(true);
  expect(title!.x + title!.width).toBeLessThanOrEqual(card!.x + card!.width);
});
test('compact swarm members expose their failure reason', async ({ page }) => {
  await capture(page, 'swarm-reason', '#compact');
  await verify(page.locator('#compact .swarm-cell').first()).toHaveAttribute('title', /Permission denied while reading report.ts/);
});
test('swarm inspector targets retain button semantics', async ({ page }) => {
  await capture(page, 'swarm-buttons', '#compact');
  expect(await page.locator('#compact').getByRole('button').count()).toBe(33);
});
test('edit diff previews preserve indentation and distinguish additions from removals', async ({ page }) => {
  await page.locator('#diff .tl-head').click();
  await capture(page, 'diff-formatting', '#diff');
  const styles = await page.locator('#diff .td-line').evaluateAll(lines => lines.map(line => ({ whiteSpace: getComputedStyle(line).whiteSpace, color: getComputedStyle(line).color })));
  expect(['pre', 'pre-wrap', 'break-spaces']).toContain(styles[1]!.whiteSpace);
  expect(styles[1]!.color).not.toBe(styles[2]!.color);
});
test('successful follow-ups return keyboard focus to the input', async ({ page }) => {
  const input = page.locator('.si-input');
  await input.fill('Please inspect the return value');
  await input.press('Enter');
  await expect(page.getByLabel('Sent messages')).toHaveText('1');
  await capture(page, 'followup-focus', '#inspector');
  await verify(input).toBeFocused();
});
test('active-task empty state describes the filter', async ({ page }) => {
  await page.locator('#tasks .kt-tab').nth(1).click();
  await capture(page, 'active-empty', '#tasks');
  await verify(page.locator('#tasks .kt-empty')).toHaveText('No active tasks in this session.');
});
test('task prompt disclosure exposes its expanded state', async ({ page }) => {
  const prompt = page.locator('.si-prompt-head');
  await prompt.click();
  await capture(page, 'prompt-expanded', '#inspector');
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
  await capture(page, 'mode-failure', '#badges');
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
    await capture(page, `responsive-${width}`, '#swarm-model');
    for (const selector of ['#long-profile .sa-phase', '#swarm-model .swarm-model', '#swarm-model .swarm-title']) {
      const inside = await page.locator(selector).evaluate(el => { const child = el.getBoundingClientRect(); const card = el.closest('.single-agent-card, .swarm-card')!.getBoundingClientRect(); return child.left >= card.left && child.right <= card.right; });
      expect(inside).toBe(true);
    }
  }
});

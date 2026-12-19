import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
const url = 'http://127.0.0.1:28714/tests/workbench/fixtures/tool-cards-next/index.html?token=tool-cards-next';
const verify = expect.configure({ timeout: 1800 });
let server: ChildProcess;
async function capture(page: any, issue: string, selector: string) {
  const dir = 'temp/artifacts/web-ux-next/tool-cards';
  await mkdir(dir, { recursive: true });
  const prefix = `${dir}/${issue}-${process.env.AUDIT_EVIDENCE ?? 'after'}`;
  await page.locator(selector).screenshot({ path: `${prefix}.png` });
  await writeFile(`${prefix}.json`, JSON.stringify(await page.locator(selector).evaluate((el: HTMLElement) => ({ text: el.innerText, width: el.clientWidth, scrollWidth: el.scrollWidth })), null, 2));
}
test.beforeAll(async () => {
  server = spawn(process.execPath, ['tests/workbench/fixtures/tool-cards-next/server.mjs'], { cwd: process.cwd(), stdio: 'pipe' });
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('Tool cards fixture did not start');
});
test.afterAll(async () => { if (server && !server.killed) { server.kill(); await once(server, 'exit'); } });
test.beforeEach(async ({ page }) => { await page.goto(url); await expect(page.locator('.si-input')).toBeVisible(); });
test('empty writes expose their empty file preview and copy the empty content', async ({ page }) => {
  await page.locator('#empty-write .tl-head').click();
  await capture(page, 'empty-write', '#empty-write');
  await verify(page.locator('#empty-write .tl-head')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#empty-write .tool-output')).toHaveText('Empty file');
  await page.getByRole('button', { name: 'Copy file content', exact: true }).click();
  expect(await page.evaluate(() => (window as any).fixture.copied.value)).toBe('');
});
test('opening existing running bash output follows the latest line', async ({ page }) => {
  await page.locator('#bash .tl-head').click();
  await page.waitForTimeout(180);
  await capture(page, 'bash-tail', '#bash');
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
  await capture(page, 'final-history', '#inspector');
  await verify(page.locator('#inspector .history-message')).toHaveText('Final review: all changes verified');
});
test('long inspector profile names stay clear of toolbar actions at narrow widths', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('main').evaluate(el => { el.style.display = 'block'; });
  await page.locator('#inspector').evaluate(el => { el.style.width = '340px'; });
  await page.evaluate(() => { (window as any).fixture.session.agents.value.agent.profileName = 'reviewprofile'.repeat(24); });
  await capture(page, 'profile-toolbar', '#inspector');
  const profile = await page.locator('.si-badge').boundingBox();
  const actions = await page.locator('.si-actions').boundingBox();
  expect(profile!.x + profile!.width).toBeLessThanOrEqual(actions!.x);
  expect(await page.locator('#inspector').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});
test('an unavailable subagent snapshot does not report successful completion', async ({ page }) => {
  await page.evaluate(() => { (window as any).fixture.session.agents.value = {}; });
  await capture(page, 'missing-status', '#inspector');
  await verify(page.locator('.si-status')).toHaveText('unavailable');
});
test('swarm setup failures retain the tool error when argument items exist', async ({ page }) => {
  await capture(page, 'swarm-setup-error', '#swarm');
  await verify(page.locator('#swarm')).toContainText('Requested subagent profile does not exist: reviewer');
});

import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
let server: ChildProcess;
async function capture(page: any, issue: string, selector?: string) {
  await mkdir('temp/artifacts/agent-tools-audit', { recursive: true });
  const path = `temp/artifacts/agent-tools-audit/${issue}-${process.env.AUDIT_EVIDENCE ?? 'after'}.png`;
  if (selector) await page.locator(selector).screenshot({ path });
  else await page.screenshot({ path, fullPage: true });
}
const url = 'http://127.0.0.1:28644/tests/workbench/fixtures/agent-tools-audit/index.html?token=agent-tools-audit';
test.beforeAll(async () => {
  server = spawn(process.execPath, ['tests/workbench/fixtures/agent-tools-audit/server.mjs'], { cwd: process.cwd(), stdio: 'pipe' });
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Agent tools audit fixture did not start');
});
test.afterAll(async () => { if (server && !server.killed) { server.kill(); await once(server, 'exit'); } });
test.beforeEach(async ({ page }) => { await page.goto(url); await expect(page.locator('.si-input')).toBeVisible(); });
test('successful empty reads still offer a file preview', async ({ page }) => {
  const read = page.locator('#empty .tl-head');
  await read.click();
  await capture(page, 'empty-read', '#empty');
  await expect(read).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#empty .tool-output')).toHaveText('Empty file');
  await expect(page.locator('#empty .tl-body')).toHaveClass(/open/);
});
test('long subagent metadata keeps inspector and background actions in the card', async ({ page }) => {
  await capture(page, 'agent-actions', '#single');
  const card = await page.locator('#single .single-agent-card').boundingBox();
  const action = await page.locator('#single button[title="Open subagent inspector"]').boundingBox();
  expect(action!.x + action!.width).toBeLessThanOrEqual(card!.x + card!.width);
});
test('long inspector header values stay within its panel', async ({ page }) => {
  await page.evaluate(() => { const session = (window as any).fixture.session; session.agents.value['agent-1'].description = 'longdescription'.repeat(30); });
  await capture(page, 'inspector-header');
  const sizes = await page.locator('#inspector').evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth }));
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.width);
});
test('narrow swarm members fit without clipping the inspector target', async ({ page }) => {
  await capture(page, 'swarm', '#swarm');
  const grid = await page.locator('.swarm-grid').boundingBox();
  const cell = await page.locator('.swarm-cell').boundingBox();
  expect(cell!.x + cell!.width).toBeLessThanOrEqual(grid!.x + grid!.width);
});
test('running task and agent durations advance while idle', async ({ page }) => {
  const before = Number((await page.locator('.kt-row-sub').innerText()).match(/(\d+)s/)![1]);
  const agentBefore = Number((await page.locator('.sa-meta').innerText()).match(/(\d+)s/)![1]);
  const inspectorBefore = Number((await page.locator('.si-meta').innerText()).match(/(\d+)s/)![1]);
  await page.waitForTimeout(2100);
  await capture(page, 'duration', '#tasks');
  expect(Number((await page.locator('.kt-row-sub').innerText()).match(/(\d+)s/)![1])).toBeGreaterThan(before);
  expect(Number((await page.locator('.sa-meta').innerText()).match(/(\d+)s/)![1])).toBeGreaterThan(agentBefore);
  expect(Number((await page.locator('.si-meta').innerText()).match(/(\d+)s/)![1])).toBeGreaterThan(inspectorBefore);
});
test('failed task stop and background actions show an actionable failure', async ({ page }) => {
  await page.getByRole('button', { name: 'Stop task', exact: true }).click();
  await capture(page, 'action-failure');
  await expect(page.locator('#notices')).toContainText('Task stop failed');
  await page.locator('#single button[title^="Move to background"]').click();
  await expect(page.locator('#notices')).toContainText('Background action failed');
  await page.getByRole('button', { name: 'Stop subagent', exact: true }).click();
  await expect(page.locator('#notices')).toContainText('Agent stop failed');
});
test('a rejected follow-up keeps the draft available for retry', async ({ page }) => {
  await page.locator('.si-input').fill('Please review the final diff');
  await page.locator('.si-send-btn').click();
  await capture(page, 'follow-up', '#inspector');
  await expect(page.locator('.si-input')).toHaveValue('Please review the final diff');
  await expect(page.locator('#notices')).toContainText('Failed to send message');
});

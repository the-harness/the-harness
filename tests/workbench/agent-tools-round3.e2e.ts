import { test, expect } from '@playwright/test';
import { startFixtureServer, type FixtureServer } from './fixtures/start-fixture-server';

let fixtureServer: FixtureServer | undefined;
test.beforeAll(async () => {
  fixtureServer = await startFixtureServer({
    fixture: 'agent-tools-round3',
    resolveId: (id, importer, mock) =>
      (importer?.includes('packages/kimi-swarm/src/ui/') ||
        importer?.endsWith('/subagent/src/ui/AgentMailMessageView.vue')) &&
      (id.startsWith('@harness/') || id.includes('/service.ts') || id === '../types.ts')
        ? mock
        : undefined,
  });
});
test.afterAll(async () => { await fixtureServer?.close(); });
test.beforeEach(async ({ page }) => { await page.goto(fixtureServer!.url); });
test('rejected empty swarm shows a terminal status',async({page})=>{
  await expect(page.locator('#empty .swarm-status-text')).toHaveText('Failed.');
});
test('failed swarm does not claim completion when another member succeeded',async({page})=>{
  await expect(page.locator('#mixed .swarm-status-text')).toHaveText('Failed.');
});
test('null agent arguments preserve the tool error card',async({page})=>{
  await expect(page.locator('#null .single-agent-card')).toBeVisible();
  await expect(page.locator('#null')).toContainText('Expected object');
});
test('unbroken agent sender fits the mail container',async({page})=>{
  await expect(page.locator('#mail .agent-mail-head')).toBeVisible();
  expect(await page.locator('#mail').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
});

import { expect, test } from '@playwright/test';
import { startFixtureServer, type FixtureServer } from './fixtures/start-fixture-server';

const verify = expect.configure({ timeout: 1500 });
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
    fixture: 'tool-cards-dec09',
    unocss: true,
    resolveId: (id, importer, mock) => {
      if (
        importer?.includes('packages/kimi-swarm/src/ui/') &&
        (mocked.has(id) || id.includes('/service.ts') || id.includes('/tabs/'))
      )
        return mock;
      if (
        importer?.includes('packages/ui-markdown/src/MarkdownCodeBlock.vue') &&
        ['@harness/ui-di', '@harness/ui-theme', '@harness/ui-notifications'].includes(id)
      )
        return mock;
    },
  });
});
test.afterAll(async () => {
  await fixtureServer?.close();
});
test.beforeEach(async ({ page }) => {
  await page.goto(fixtureServer!.url);
  await expect(page.locator('#mixed .swarm-status-text')).toBeVisible();
});

test('empty generic tool results retain an expandable output', async ({ page }) => {
  const header = page.locator('#empty .tl-head');
  await header.click();
  await verify(header).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#empty .tool-output')).toHaveText('No output');
  await expect(page.locator('#empty').getByRole('button', { name: 'Copy output', exact: true })).toBeDisabled();
});

test('completed commands show an explicit empty output', async ({ page }) => {
  await page.locator('#bash-empty .tl-head').click();
  await verify(page.locator('#bash-empty .tool-output')).toHaveText('No output');
});

test('long highlighted commands keep their copy action visible', async ({ page }) => {
  await page.locator('#command .tl-head').click();
  const fits = await page.locator('#command button[aria-label="Copy command"]').evaluate(el => {
    const button = el.getBoundingClientRect(); const panel = el.closest('.tool-panel')!.getBoundingClientRect();
    return button.right <= panel.right && button.left >= panel.left;
  });
  expect(fits).toBe(true);
});

test('plain command details preserve multiline scripts', async ({ page }) => {
  await page.locator('#plain-command .tl-head').click();
  const whitespace = await page.locator('#plain-command .tool-panel-head code, #plain-command .tool-command').first().evaluate(el => getComputedStyle(el).whiteSpace);
  expect(['pre', 'pre-wrap', 'break-spaces']).toContain(whitespace);
});

test('long tool names leave the error indicator inside their row', async ({ page }) => {
  const fits = await page.locator('#long-name .tl-name').evaluate(el => {
    const name = el.getBoundingClientRect(); const tail = el.closest('.tl-head')!.querySelector('.tl-tail')!.getBoundingClientRect();
    return name.right <= tail.left;
  });
  expect(fits).toBe(true);
});

for (const id of ['read-path', 'edit-path']) {
  test(`expanded ${id} keeps the file name visible after a long directory`, async ({ page }) => {
    await page.locator(`#${id} .tl-head`).click();
    const visible = await page.locator(`#${id} .tool-panel-path .tl-file`).evaluate(el => {
      const file = el.getBoundingClientRect(); const panel = el.closest('.tool-panel-path')!.getBoundingClientRect();
      return file.left < panel.right && file.right <= panel.right && file.width > 50;
    });
    expect(visible).toBe(true);
  });
}

test('write previews with a diff describe the actual copied format', async ({ page }) => {
  await page.locator('#write-diff .tl-head').click();
  const button = page.locator('#write-diff').getByRole('button', { name: 'Copy diff', exact: true });
  await verify(button).toBeVisible();
  await button.click();
  expect(await page.evaluate(() => (window as any).fixture.copied.value)).toBe('+new content');
  const copiedButton = page.locator('#write-diff').getByRole('button', { name: 'Diff copied', exact: true });
  await verify(copiedButton.locator('.i-codicon-check')).toBeVisible();
  await expect(button.locator('.i-codicon-copy')).toBeVisible({ timeout: 2500 });
});

test('wide subagent metadata leaves the inspector and background actions visible', async ({ page }) => {
  const fits = await page.locator('#wide .sa-actions').evaluate(el => {
    const actions = el.getBoundingClientRect(); const card = el.closest('.single-agent-card')!.getBoundingClientRect();
    return actions.left >= card.left && actions.right <= card.right;
  });
  expect(fits).toBe(true);
});

for (const [id, label] of [['queued', 'Queued'], ['spawning', 'Starting']]) {
  test(`${id} subagent snapshots retain their active phase after tool acknowledgement`, async ({ page }) => {
    await verify(page.locator(`#${id} .sa-phase`)).toHaveText(label!);
  });
}

test('background requests cannot be submitted again while pending', async ({ page }) => {
  await page.locator('#wide').evaluate(el => { el.style.width = '360px'; });
  const button = page.locator('#wide button[title^="Move to background"]');
  await button.click();
  await verify(button).toBeDisabled();
  expect(await page.evaluate(() => (window as any).fixture.detaches.value)).toBe(1);
  await page.evaluate(() => (window as any).fixture.finishDetach());
  await expect(button).toBeEnabled();
});

test('long subagent tool targets keep their status icon visible', async ({ page }) => {
  await page.locator('#wide').evaluate(el => { el.style.width = '360px'; });
  const fits = await page.locator('#wide .sa-tool-line > :last-child').evaluate(el => {
    const icon = el.getBoundingClientRect(); const row = el.parentElement!.getBoundingClientRect();
    return icon.left >= row.left && icon.right <= row.right && icon.width > 0;
  });
  expect(fits).toBe(true);
});

test('failed command tasks retain their command and exit reason', async ({ page }) => {
  await verify(page.locator('#tasks .kt-detail')).toContainText('exit code: 2');
  await expect(page.locator('#tasks .kt-detail')).toContainText('stop reason: error');
  await expect(page.locator('#tasks .kt-detail')).toContainText('pnpm build --filter web');
});

test('finished task empty output does not promise a future capture', async ({ page }) => {
  await verify(page.locator('#tasks .kt-output')).toHaveText('No output captured');
});

import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';

const port = Number(process.env.CARDS_TEST_PORT ?? 28724);
const url = `http://127.0.0.1:${port}/tests/workbench/fixtures/tool-cards-dec09/index.html?token=tool-cards-dec09`;
const verify = expect.configure({ timeout: 1500 });
let server: ChildProcess;

async function capture(page: Page, id: string, name = id) {
  const dir = process.env.CARDS_EVIDENCE_DIR ?? 'temp/artifacts/web-ux-dec09-cards';
  await mkdir(dir, { recursive: true });
  const prefix = `${dir}/${name}-${process.env.AUDIT_EVIDENCE ?? 'after'}`;
  const target = page.locator(`#${id}`);
  await target.screenshot({ path: `${prefix}.png`, animations: 'disabled' });
  await writeFile(`${prefix}.json`, JSON.stringify({ url: page.url(), viewport: page.viewportSize(), component: id,
    state: await target.evaluate((el: HTMLElement) => ({ text: el.innerText, width: el.clientWidth, scrollWidth: el.scrollWidth })),
  }, null, 2));
}

test.beforeAll(async () => {
  server = spawn(process.execPath, ['tests/workbench/fixtures/tool-cards-dec09/server.mjs'], { cwd: process.cwd(), stdio: 'pipe' });
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok && response.headers.get('x-tool-cards-root') === process.cwd()) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('Tool cards fixture did not start');
});
test.afterAll(async () => {
  if (server && server.exitCode === null && !server.killed) { server.kill(); await once(server, 'exit'); }
});
test.beforeEach(async ({ page }) => {
  await page.goto(url);
  await expect(page.locator('#mixed .swarm-status-text')).toBeVisible();
});

test('empty generic tool results retain an expandable output', async ({ page }) => {
  const header = page.locator('#empty .tl-head');
  await header.click();
  await capture(page, 'empty');
  await verify(header).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#empty .tool-output')).toHaveText('No output');
  await expect(page.locator('#empty').getByRole('button', { name: 'Copy output', exact: true })).toBeDisabled();
});

test('completed commands show an explicit empty output', async ({ page }) => {
  await page.locator('#bash-empty .tl-head').click();
  await capture(page, 'bash-empty');
  await verify(page.locator('#bash-empty .tool-output')).toHaveText('No output');
});

test('long highlighted commands keep their copy action visible', async ({ page }) => {
  await page.locator('#command .tl-head').click();
  await capture(page, 'command');
  const fits = await page.locator('#command button[aria-label="Copy command"]').evaluate(el => {
    const button = el.getBoundingClientRect(); const panel = el.closest('.tool-panel')!.getBoundingClientRect();
    return button.right <= panel.right && button.left >= panel.left;
  });
  expect(fits).toBe(true);
});

test('plain command details preserve multiline scripts', async ({ page }) => {
  await page.locator('#plain-command .tl-head').click();
  await capture(page, 'plain-command');
  const whitespace = await page.locator('#plain-command .tool-panel-head code, #plain-command .tool-command').first().evaluate(el => getComputedStyle(el).whiteSpace);
  expect(['pre', 'pre-wrap', 'break-spaces']).toContain(whitespace);
});

test('long tool names leave the error indicator inside their row', async ({ page }) => {
  await capture(page, 'long-name');
  const fits = await page.locator('#long-name .tl-name').evaluate(el => {
    const name = el.getBoundingClientRect(); const tail = el.closest('.tl-head')!.querySelector('.tl-tail')!.getBoundingClientRect();
    return name.right <= tail.left;
  });
  expect(fits).toBe(true);
});

for (const id of ['read-path', 'edit-path']) {
  test(`expanded ${id} keeps the file name visible after a long directory`, async ({ page }) => {
    await page.locator(`#${id} .tl-head`).click();
    await capture(page, id);
    const visible = await page.locator(`#${id} .tool-panel-path .tl-file`).evaluate(el => {
      const file = el.getBoundingClientRect(); const panel = el.closest('.tool-panel-path')!.getBoundingClientRect();
      return file.left < panel.right && file.right <= panel.right && file.width > 50;
    });
    expect(visible).toBe(true);
  });
}

test('write previews with a diff describe the actual copied format', async ({ page }) => {
  await page.locator('#write-diff .tl-head').click();
  await capture(page, 'write-diff');
  await verify(page.locator('#write-diff').getByRole('button', { name: 'Copy diff', exact: true })).toBeVisible();
  await page.locator('#write-diff').getByRole('button', { name: 'Copy diff', exact: true }).click();
  expect(await page.evaluate(() => (window as any).fixture.copied.value)).toBe('+new content');
});

test('wide subagent metadata leaves the inspector and background actions visible', async ({ page }) => {
  await capture(page, 'wide', 'wide-metadata');
  const fits = await page.locator('#wide .sa-actions').evaluate(el => {
    const actions = el.getBoundingClientRect(); const card = el.closest('.single-agent-card')!.getBoundingClientRect();
    return actions.left >= card.left && actions.right <= card.right;
  });
  expect(fits).toBe(true);
});

for (const [id, label] of [['queued', 'Queued'], ['spawning', 'Starting']]) {
  test(`${id} subagent snapshots retain their active phase after tool acknowledgement`, async ({ page }) => {
    await capture(page, id!);
    await verify(page.locator(`#${id} .sa-phase`)).toHaveText(label!);
  });
}

test('background requests cannot be submitted again while pending', async ({ page }) => {
  await page.locator('#wide').evaluate(el => { el.style.width = '360px'; });
  const button = page.locator('#wide button[title^="Move to background"]');
  await button.click();
  await capture(page, 'wide', 'background-pending');
  await verify(button).toBeDisabled();
  expect(await page.evaluate(() => (window as any).fixture.detaches.value)).toBe(1);
  await page.evaluate(() => (window as any).fixture.finishDetach());
  await expect(button).toBeEnabled();
});

test('long subagent tool targets keep their status icon visible', async ({ page }) => {
  await page.locator('#wide').evaluate(el => { el.style.width = '360px'; });
  await capture(page, 'wide', 'tool-status');
  const fits = await page.locator('#wide .sa-tool-line > :last-child').evaluate(el => {
    const icon = el.getBoundingClientRect(); const row = el.parentElement!.getBoundingClientRect();
    return icon.left >= row.left && icon.right <= row.right && icon.width > 0;
  });
  expect(fits).toBe(true);
});

test('failed command tasks retain their command and exit reason', async ({ page }) => {
  await capture(page, 'tasks', 'task-exit');
  await verify(page.locator('#tasks .kt-detail')).toContainText('exit code: 2');
  await expect(page.locator('#tasks .kt-detail')).toContainText('stop reason: error');
  await expect(page.locator('#tasks .kt-detail')).toContainText('pnpm build --filter web');
});

test('finished task empty output does not promise a future capture', async ({ page }) => {
  await capture(page, 'tasks', 'task-empty');
  await verify(page.locator('#tasks .kt-output')).toHaveText('No output captured');
});

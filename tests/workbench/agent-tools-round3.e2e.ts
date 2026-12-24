import { test, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
let server: ChildProcess;
test.beforeAll(async () => {
  server=spawn(process.execPath,['tests/workbench/fixtures/agent-tools-round3/server.mjs'],{cwd:process.cwd(),stdio:'pipe'});
  for(let attempt=0;attempt<100;attempt++){
    try{if((await fetch('http://127.0.0.1:28654/tests/workbench/fixtures/agent-tools-round3/index.html?token=agent-tools-round3')).ok)return;}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw Error('Agent fixture did not start');
});
test.afterAll(async()=>{if(server&&!server.killed){server.kill();await once(server,'exit');}});
test.beforeEach(async({page})=>{await page.goto('http://127.0.0.1:28654/tests/workbench/fixtures/agent-tools-round3/index.html?token=agent-tools-round3');});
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

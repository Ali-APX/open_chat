import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { databaseFixture } from '../test/database-fixture.js';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { createApp } from '../server/index.js';

test('desktop and mobile accounts can exchange messages through the interface',async t => {
  const port = Number(process.env.BROWSER_TEST_PORT ?? 3086);
  const origin = 'http://localhost:'+port;
  const database = 'open_chat_browser_'+randomUUID().replaceAll('-','');
  const uri = process.env.MONGODB_TEST_URI ?? 'mongodb://127.0.0.1:27017/?replicaSet=openchat';
  const setup = await databaseFixture({uri,database});
  let server;
  t.after(async () => {
    try {
      if (server) {
        await new Promise(resolve => server.close(resolve));
        await server.dataClosed;
      }
      await setup.drop();
    } finally { await setup.close(); }
  });
  server = (await createApp({database,uri,origin})).listen(port);
  await once(server,'listening');
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',headless:true});
  try {
    const desktop = await browser.newPage({viewport:{width:1440,height:900}});
    const mobile = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors = [];
    async function register(page,username) {
      page.on('pageerror',error => errors.push(error.message));
      await page.goto(origin);
      await page.getByRole('button',{name:'Create an account'}).click();
      await page.getByLabel('Username',{exact:true}).fill(username);
      await page.getByLabel('Password',{exact:true}).fill('a long test password 2026');
      await page.getByRole('button',{name:'Create account',exact:true}).click();
      await page.getByRole('button',{name:'Settings',exact:true}).waitFor();
    }
    await register(desktop,'alice');
    await register(mobile,'bob');
    await desktop.getByRole('searchbox',{name:'Search people and chats'}).fill('bob');
    await desktop.getByRole('button',{name:/bob @bob/i}).click();
    await desktop.getByRole('button',{name:'Message',exact:true}).click();
    const composer = desktop.getByRole('textbox',{name:'Message',exact:true});
    await composer.fill('Hello from desktop');
    await composer.press('Enter');
    await desktop.getByText('Hello from desktop',{exact:true}).first().waitFor();
    await mobile.getByRole('button',{name:/alice.*Hello from desktop/i}).click();
    await mobile.getByRole('article').getByText('Hello from desktop',{exact:true}).waitFor();
    assert.equal(await mobile.getByRole('searchbox',{name:'Search people and chats'}).isVisible(),false);
    await mobile.getByRole('textbox',{name:'Message',exact:true}).fill('Hello from mobile');
    await mobile.getByRole('button',{name:'Send message'}).click();
    await desktop.getByRole('article').getByText('Hello from mobile',{exact:true}).waitFor();
    await composer.fill('**Formatted message** <b>literal</b>');
    await composer.press('Enter');
    const formatted = mobile.getByRole('article').filter({hasText:'Formatted message'});
    await formatted.locator('strong').getByText('Formatted message',{exact:true}).waitFor();
    assert.equal(await formatted.locator('b').count(),0);
    await desktop.getByRole('button',{name:'Message options'}).last().click();
    await desktop.getByRole('button',{name:'Forward text'}).click();
    const forwardDialog = desktop.getByRole('dialog',{name:'Forward text'});
    await forwardDialog.getByLabel('Destination').selectOption({label:'bob'});
    await forwardDialog.getByRole('button',{name:'Forward',exact:true}).click();
    await mobile.getByRole('article').filter({hasText:'Formatted message'}).nth(1).waitFor();
    await desktop.getByRole('button',{name:'Create poll',exact:true}).click();
    const pollDialog = desktop.getByRole('dialog',{name:'Create poll'});
    await pollDialog.getByLabel('Question').fill('Best meeting slot?');
    await pollDialog.getByLabel('Choices, one per line').fill('Morning\nAfternoon');
    await pollDialog.getByRole('button',{name:'Send poll'}).click();
    const mobilePoll = mobile.getByRole('article').filter({hasText:'Best meeting slot?'});
    await mobilePoll.getByRole('radio',{name:/Morning/}).check();
    await mobilePoll.getByRole('button',{name:'Vote',exact:true}).click();
    const desktopPoll = desktop.getByRole('article').filter({hasText:'Best meeting slot?'});
    await desktopPoll.getByRole('radio',{name:/Morning 1/}).waitFor();
    await desktop.getByRole('button',{name:'Message options'}).last().click();
    await desktop.getByRole('button',{name:'Save message',exact:true}).click();
    await desktop.getByLabel('Personal note').fill('Planning');
    await desktop.getByRole('button',{name:'Save message',exact:true}).click();
    await desktop.getByRole('button',{name:'Saved messages',exact:true}).click();
    await desktop.getByRole('dialog',{name:'Saved messages'}).getByText('Planning',{exact:true}).waitFor();
    await desktop.getByRole('button',{name:'Close dialog'}).click();
    await desktop.getByRole('button',{name:'Folders',exact:true}).click();
    await desktop.getByRole('button',{name:'New folder',exact:true}).click();
    await desktop.getByLabel('Folder name').fill('Colleagues');
    await desktop.getByRole('checkbox',{name:'bob',exact:true}).check();
    await desktop.getByRole('button',{name:'Save folder',exact:true}).click();
    await desktop.getByRole('button',{name:'Colleagues',exact:true}).waitFor();
    await desktop.getByRole('button',{name:'Conversation options'}).click();
    await desktop.getByRole('button',{name:'Schedule a message'}).click();
    await desktop.getByRole('dialog',{name:'Schedule a message'}).getByLabel('Message',{exact:true}).fill('Later today');
    await desktop.getByRole('button',{name:'Schedule message'}).click();
    await desktop.getByRole('dialog',{name:'Scheduled messages'}).getByText('Later today').waitFor();
    await desktop.getByRole('button',{name:'Cancel message',exact:true}).click();
    await desktop.getByRole('button',{name:'Cancel scheduled message',exact:true}).click();
    await desktop.getByText('No scheduled messages',{exact:true}).waitFor();
    await desktop.getByRole('button',{name:'Close dialog'}).click();
    await desktop.getByRole('button',{name:'Conversation options'}).click();
    await desktop.getByRole('button',{name:'Mark as unread'}).click();
    await desktop.getByRole('button',{name:'Unread',exact:true}).click();
    const marker = desktop.getByRole('img',{name:'Marked unread'});
    await marker.waitFor();
    await desktop.reload();
    await desktop.getByRole('button',{name:'Unread',exact:true}).click();
    await marker.waitFor();
    await desktop.getByRole('button',{name:/bob.*Marked unread/i}).click();
    await desktop.getByText('No unread conversations',{exact:true}).waitFor();
    await mobile.getByRole('button',{name:'Back to conversations'}).click();
    await mobile.getByRole('searchbox',{name:'Search people and chats'}).waitFor();
    for (const width of [320,360,375,390,430,768,1024,1280,1440,1920]) {
      await desktop.setViewportSize({width,height:800});
      assert.equal(await desktop.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true,`overflow at ${width}px`);
    }
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

const { chromium } = require('playwright');
const fs = require('node:fs');

async function run() {
  const { url, steps, response } = JSON.parse(fs.readFileSync(0, 'utf8'));
  const start = new URL(url);
  const channel = process.env.WORKFLOW_BROWSER_CHANNEL || 'msedge';
  const browser = await chromium.launch({channel, headless: true}).catch(() =>
    chromium.launch({headless: true}));
  try {
    const context = await browser.newContext({serviceWorkers: 'block', acceptDownloads: false});
    await context.route('**/*', route => new URL(route.request().url()).origin === start.origin
      ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const landing = await page.goto(url, {timeout: 10000});
    if (!landing?.ok() || new URL(page.url()).origin !== start.origin) {
      throw new Error('真实应用入口没有返回成功的同源网页');
    }
    if (!(landing.headers()['content-type'] || '').includes('text/html')) {
      throw new Error('用户入口须返回可直接使用的 HTML 页面');
    }
    let actionStarted = false;
    let observedWrite = null;
    page.on('response', reply => {
      const target = new URL(reply.url());
      if (actionStarted && target.origin === start.origin && target.pathname === response.path
          && reply.request().method() === response.method && reply.status() === response.status) {
        observedWrite = reply;
      }
    });
    for (const step of steps) {
      const locator = page.locator(step.selector);
      if (step.action === 'click') {
        actionStarted = true;
        await locator.click();
      } else if (step.action === 'fill') {
        await locator.fill(step.value);
      } else {
        await locator.filter({hasText: step.value}).waitFor({state: 'visible'});
      }
    }
    if (!observedWrite || await observedWrite.finished()) {
      throw new Error('页面操作后没有捕获约定的完整业务写入响应');
    }
    if (errors.length) throw new Error(errors.join(' / '));
    process.stdout.write(JSON.stringify({
      ok: true,
      detail: `真实应用入口与浏览器业务流程通过（${steps.length} 步，${response.method} ${response.path} → ${response.status}）`,
    }));
  } finally {
    await browser.close();
  }
}

run().catch(error => {
  process.stderr.write(String(error.message));
  process.exitCode = 1;
});

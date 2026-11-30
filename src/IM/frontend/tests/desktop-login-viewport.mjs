import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const { port, boot_nonce } = JSON.parse(await readFile(process.argv[2], 'utf8'));
const bootstrap = new URL('/desktop/bootstrap', `http://127.0.0.1:${port}`);
bootstrap.searchParams.set('nonce', boot_nonce);
bootstrap.searchParams.set('next', '/login');
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chrome' });

try {
  const page = await browser.newPage();
  for (const [width, height] of [[1280, 729], [900, 600], [700, 620], [380, 560]]) {
    await page.setViewportSize({ width, height });
    await page.goto(bootstrap.toString());
    const form = page.locator('html[data-crewden-desktop="true"] .crew-account--login');
    await form.locator('#username').waitFor();
    for (const phase of ['login', 'server editor', 'field errors']) {
      if (phase === 'server editor') {
        await form.getByTestId('desktop-server-bar').getByRole('button').click();
        await form.getByTestId('desktop-server-editor').getByRole('textbox').fill('http://192.168.1.10:8000');
        await form.getByTestId('desktop-private-http-hint').waitFor();
      } else if (phase === 'field errors') {
        await form.locator('button[type="submit"]').click();
        await form.locator('#username[aria-invalid="true"]').waitFor();
      }
      await form.locator('#password').hover();
      await page.mouse.wheel(0, height);
      const problems = await form.evaluate(root => {
        const elements = [document.scrollingElement, root, ...root.querySelectorAll('main, .crew-account-shell, .crew-account-form-region')];
        const problems = elements.filter(el => el.scrollTop || el.scrollHeight > el.clientHeight + 1).map(el => el.className || el.tagName);
        for (const el of root.querySelectorAll('.crew-account-panel input, .crew-account-panel button, .im-auth-footer a')) {
          const rect = el.getBoundingClientRect();
          if (!rect.height || rect.top < 0 || rect.bottom > innerHeight) problems.push(el.id || el.textContent);
        }
        return problems;
      });
      assert.deepEqual(problems, [], `Login layout at ${width}×${height}, ${phase}: ${problems.join(', ')}`);
    }
  }
  console.log('Packaged Desktop login fits the default and compact viewports.');
} finally {
  await browser.close();
}

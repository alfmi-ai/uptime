const defaultViewport = { width: 1280, height: 720 };

export function createPlaywrightScreenshotter({
  launchOptions = { headless: true },
  viewport = defaultViewport,
  timeoutMs = 15_000
} = {}) {
  let browserPromise;

  async function getBrowser() {
    if (browserPromise) {
      let browser;
      try { browser = await browserPromise; }
      catch (error) {
        browserPromise = null;
        throw error;
      }
      if (browser.isConnected()) return browser;
      browserPromise = null;
    }
    browserPromise = import('playwright')
      .then(({ chromium }) => chromium.launch(launchOptions))
      .catch((error) => {
        browserPromise = null;
        throw error;
      });
    return browserPromise;
  }

  return {
    async capture(url, screenshotPath) {
      const browser = await getBrowser();
      const context = await browser.newContext({
        viewport,
        ignoreHTTPSErrors: true
      });
      try {
        const page = await context.newPage();
        await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
        await page.screenshot({ path: screenshotPath, type: 'png' });
      } finally {
        await context.close().catch(() => {});
      }
    },
    async close() {
      const pending = browserPromise;
      browserPromise = null;
      if (!pending) return;
      try { await (await pending).close(); } catch {}
    }
  };
}

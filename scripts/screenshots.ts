/**
 * Captures the front page (or the state PREPARE clicks to) of every project that has both `url` and `image`
 * in its frontmatter, and saves it to the image path.
 *
 * Usage: pnpm screenshots            (all projects)
 *        pnpm screenshots stramin    (one project by file name)
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Page } from '@playwright/test';

const CONTENT_DIR = path.resolve('src/content/projects');
const VIEWPORT = { width: 1440, height: 900 };

/** Clicks that take a site from its empty start page to something worth showing. */
const PREPARE: Record<string, (page: Page) => Promise<void>> = {
  'electricity-prices': async (page) => {
    await page.getByLabel('Dit postnummer').fill('8000');
    await page.getByRole('button', { name: 'Find netselskab' }).click();
    await page.getByRole('radio').first().click();
    await page.getByRole('heading', { name: 'I dag' }).waitFor();
    // Cards only show the top 16:7 of the image: start at the price so the chart fits too.
    await page.evaluate(() => scrollTo(0, 95));
  },
  'ai-support-bot': async (page) => {
    await page.getByRole('button', { name: 'Eller prøv en opdigtet frisør' }).click();
    await page.getByRole('region', { name: /^Chat med/ }).waitFor();
    await page.evaluate(() => scrollTo(0, 0));
    await page.mouse.move(0, 0);
  },
};

function frontmatterValue(source: string, key: string): string | undefined {
  return new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(source)?.[1]?.trim();
}

const only = process.argv[2];
const files = (await readdir(CONTENT_DIR)).filter(
  (f) => f.endsWith('.md') && (!only || f === `${only}.md`),
);

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: VIEWPORT,
  deviceScaleFactor: 2, // 2880×1800: sharp on retina screens and as planet textures
  colorScheme: 'dark',
  reducedMotion: 'reduce',
});

for (const file of files) {
  const source = await readFile(path.join(CONTENT_DIR, file), 'utf8');
  const url = frontmatterValue(source, 'url');
  const image = frontmatterValue(source, 'image');
  if (!url || !image) continue;

  const out = path.resolve(CONTENT_DIR, image);
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 });
  await PREPARE[path.basename(file, '.md')]?.(page);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out });
  await page.close();
  console.log(`✓ ${file} → ${path.relative(process.cwd(), out)}`);
}

await browser.close();

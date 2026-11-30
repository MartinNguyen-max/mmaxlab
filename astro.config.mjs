// @ts-check
import sitemap from '@astrojs/sitemap';
import { defineConfig, fontProviders } from 'astro/config';

// https://docs.astro.build/en/reference/configuration-reference/
export default defineConfig({
  site: 'https://mmaxlab.com',
  trailingSlash: 'never',
  build: { format: 'file' },
  prefetch: { prefetchAll: true, defaultStrategy: 'hover' },
  integrations: [sitemap()],
  vite: {
    build: {
      // Lightning CSS minification merges `animation-timeline` into the `animation`
      // shorthand, which browsers reject, breaking all scroll-driven animations.
      // CSS stays small and is Brotli-compressed by Vercel. See docs/decisions.md.
      cssMinify: false,
      // three.js (the planet game) is one ~570 KB chunk, loaded lazily near the game only.
      chunkSizeWarningLimit: 700,
    },
  },
  fonts: [
    {
      name: 'Schibsted Grotesk',
      cssVariable: '--font-brand-sans',
      provider: fontProviders.fontsource(),
      weights: ['400 900'],
      styles: ['normal'],
      subsets: ['latin', 'latin-ext'],
      fallbacks: ['system-ui', 'sans-serif'],
    },
    {
      name: 'Martian Mono',
      cssVariable: '--font-brand-mono',
      provider: fontProviders.fontsource(),
      weights: ['100 800'],
      styles: ['normal'],
      subsets: ['latin', 'latin-ext'],
      fallbacks: ['ui-monospace', 'monospace'],
    },
  ],
});

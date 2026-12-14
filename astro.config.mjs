import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

const siteUrl = process.env.SITE_URL || 'https://mormeter.com';

export default defineConfig({
  output: 'static',
  site: siteUrl,
  trailingSlash: 'always',
  integrations: [
    sitemap({
      changefreq: 'weekly',
      priority: 0.8,
      lastmod: new Date()
    })
  ],
  build: {
    inlineStylesheets: 'auto'
  }
});

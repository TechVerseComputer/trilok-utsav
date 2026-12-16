import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://trilok-utsav.vercel.app', // change to the real address after deploying
  build: { inlineStylesheets: 'always' },
});

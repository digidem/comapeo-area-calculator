import { defineConfig } from 'vite'

export default defineConfig({
  // Relative asset URLs keep the build portable between GitHub Pages subpaths
  // and root-hosted environments without separate build settings.
  base: './',
})

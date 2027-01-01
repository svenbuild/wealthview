import react from '@vitejs/plugin-react';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';
import { coinLogoCatalog } from './coinLogos';

// Vite plugin: after the build, a Brotli (.br) and a gzip (.gz) copy of every text file in the output, so the server
// sends them packed without compressing on each request (@fastify/static preCompressed). A home server sends everything
// through a slow upload to the proxy, so the bytes leaving it matter most.

/** Files already packed (images, fonts) gain nothing. */
const TEXT = /\.(js|mjs|css|html|svg|json|webmanifest|txt|xml)$/;
/** Below this size the packed file saves less than a request header. */
const MIN_BYTES = 1024;

function precompress(): Plugin {
  let outDir = '';
  return {
    name: 'wealthview-precompress',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      for (const file of readdirSync(outDir, { recursive: true, withFileTypes: true })) {
        const path = join(file.parentPath, file.name);
        if (!file.isFile() || !TEXT.test(path)) continue;
        const content = readFileSync(path);
        if (content.length < MIN_BYTES) continue;
        writeFileSync(`${path}.br`, brotliCompressSync(content, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: content.length } }));
        writeFileSync(`${path}.gz`, gzipSync(content, { level: 9 }));
      }
    },
  };
}

// Dev: `npm run dev:web` with a server on :8080 (e.g. `npm run demo`); /api is proxied to it.
export default defineConfig({
  plugins: [react(), precompress()],
  // The repo-wide assets/ folder (logo and icons, made by scripts/icons.mjs, and the coin logos) is served at the web
  // root.
  publicDir: '../assets',
  define: { __COIN_LOGOS__: JSON.stringify(coinLogoCatalog()) },
  build: {
    rolldownOptions: {
      output: {
        // Few files instead of one per module, each loaded only where it is needed:
        // - vendor: the libraries every page needs (React and the router). It keeps its hash, and so stays in the
        //   browser's cache, across app updates that do not change them.
        // - uplot: the chart library, for the pages that draw a chart. Its own file, so it stays cached like vendor. Its
        //   stylesheet goes with the shell's (ui), else the shell would load the library too.
        // - charts: the chart parts built on it.
        // - ui: the shell and the parts the signed-in pages share (not the two charts only one page draws). The login
        //   page loads none of it.
        // - base: what the start of the app needs besides its entry file (the API client, the route table and the look).
        // Each page is its own file (routes.tsx).
        codeSplitting: {
          // A group holds exactly the modules named here; what they import is placed on its own.
          includeDependenciesRecursively: false,
          groups: [
            { name: 'vendor', test: /[\\/]node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/ },
            { name: 'uplot', test: /[\\/]node_modules[\\/]uplot[\\/].*\.js$/ },
            { name: 'charts', test: /[\\/]src[\\/]components[\\/]charts[\\/](uplot|TimeChart|ChartFrame|zoom|markers|widest|MonthBars)\./ },
            { name: 'ui', test: /[\\/]uPlot\.min\.css|[\\/]src[\\/](shell\.tsx|assets[\\/]sources[\\/]|api[\\/](ahead|currency|query|useApi|polling)|components[\\/](?!(look|deviceSwitch)\.|layout[\\/](Loading|SystemScreen|Mark|refract)\.|charts[\\/](Donut|Heatmap)\.))/ },
            { name: 'base', test: /[\\/]shared[\\/]src[\\/]|[\\/]src[\\/]api[\\/](client|cache|displayQuery|early)\.|[\\/]src[\\/]components[\\/](look|deviceSwitch|layout[\\/]Mark)\.|[\\/]vite[\\/]preload-helper/ },
          ],
        },
      },
    },
  },
  server: {
    proxy: { '/api': 'http://localhost:8080' },
  },
});

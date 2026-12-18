import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import type { Plugin, UserConfig } from 'vite';
import { defineConfig, loadEnv } from 'vite';
import { buildContentSecurityPolicy } from './src/hosted/content-security-policy';

const require = createRequire(import.meta.url);

const MEDIAPIPE_WASM_ROUTE = '/mediapipe/wasm';
const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
};

// The selfie liveness step loads MediaPipe's WASM runtime at run time. Serve it straight from
// node_modules so the 30 MB of binaries don't have to be copied into public/, and add it to the
// output when the page is built.
const serveMediapipeWasm = (): Plugin => ({
  name: 'serve-mediapipe-wasm',
  generateBundle() {
    const wasmDir = join(dirname(require.resolve('@mediapipe/tasks-vision')), 'wasm');

    readdirSync(wasmDir)
      .filter(fileName => CONTENT_TYPES[fileName.slice(fileName.lastIndexOf('.'))])
      .forEach(fileName => {
        this.emitFile({
          type: 'asset',
          fileName: `${MEDIAPIPE_WASM_ROUTE.slice(1)}/${fileName}`,
          source: readFileSync(join(wasmDir, fileName)),
        });
      });
  },
  configureServer(server) {
    const wasmDir = join(dirname(require.resolve('@mediapipe/tasks-vision')), 'wasm');

    server.middlewares.use(MEDIAPIPE_WASM_ROUTE, (req, res, next) => {
      const fileName = normalize(decodeURIComponent((req.url ?? '').split('?')[0])).replace(
        /^[/\\]+/,
        '',
      );
      const contentType = CONTENT_TYPES[fileName.slice(fileName.lastIndexOf('.'))];
      const filePath = join(wasmDir, fileName);

      if (!contentType || fileName.includes('..') || !existsSync(filePath)) return next();

      res.setHeader('Content-Type', contentType);
      createReadStream(filePath).pipe(res);
    });
  },
});

// Puts the page's Content-Security-Policy first into its <head>, ahead of anything it governs.
const contentSecurityPolicy = (policy: string): Plugin => ({
  name: 'content-security-policy',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: policy },
      injectTo: 'head-prepend',
    },
  ],
});

// The verification page (index.html, src/hosted/): `vite -c vite.dev.config.ts` serves it for
// development and `npm run build:hosted` builds the static files to deploy. vite.config.ts builds
// the embeddable library instead.
export default ({ mode, command }: { mode: UserConfig['mode']; command: 'build' | 'serve' }) => {
  console.log('VITE', mode);

  const policy = buildContentSecurityPolicy({
    apiUrl: loadEnv(mode ?? 'development', __dirname, 'VITE_').VITE_KYC_API_URL,
    dev: command === 'serve',
  });

  // The page calls the backend on its own origin, so it works from any device that can open it.
  // Only the end-user API is passed on; the rest of the backend stays unreachable through here.
  const proxy = {
    '/api/v1/collection-flow': {
      target: process.env.KYC_API_PROXY_TARGET || 'http://localhost:3000',
      changeOrigin: true,
    },
  };
  // Phones only allow camera access on HTTPS pages, so testing from one needs a certificate.
  const https =
    process.env.KYC_HTTPS_KEY && process.env.KYC_HTTPS_CERT
      ? {
          key: readFileSync(process.env.KYC_HTTPS_KEY),
          cert: readFileSync(process.env.KYC_HTTPS_CERT),
        }
      : undefined;

  // Everything the dev server may serve: this package and what it imports.
  const servedDirs = [
    __dirname,
    join(__dirname, '../../packages/common'),
    join(__dirname, '../../node_modules'),
  ];

  return defineConfig({
    server: {
      port: 5202,
      open: true,
      host: 'localhost',
      proxy,
      https,
      // The dev server can serve source files. No other website may read them, and nothing
      // outside this package and what it imports is served.
      cors: false,
      fs: {
        strict: true,
        allow: servedDirs,
      },
    },
    preview: {
      port: 5202,
      proxy,
      https,
      cors: false,
    },
    build: {
      outDir: 'dist-hosted',
      reportCompressedSize: true,
      chunkSizeWarningLimit: 300,
    },
    plugins: [svelte(), serveMediapipeWasm(), contentSecurityPolicy(policy)],
    define: {
      __APP_VERSION__: JSON.stringify(process.env.npm_package_version),
    },
  });
};

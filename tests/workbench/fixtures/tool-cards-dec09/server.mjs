import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createServer } from 'vite-plus';
import vue from '@vitejs/plugin-vue';

const root = process.cwd();
const port = Number(process.env.CARDS_TEST_PORT ?? 28724);
const require = createRequire(resolve(root, 'apps/web/package.json'));
const { default: UnoCSS } = await import(require.resolve('unocss/vite'));
const mock = resolve(root, 'tests/workbench/fixtures/tool-cards-dec09/mock.ts');
const mocked = new Set([
  '@harness/ui-di',
  '@harness/ui-notifications',
  '@harness/ui-workbench',
  '@harness/chat-transcript/ui',
  '@harness/llm',
  '@harness/ui-markdown',
]);

const server = await createServer({
  root,
  plugins: [
    {
      name: 'tool-card-auth',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const token = request.url.includes('token=tool-cards-dec09');
          if (!token && !request.headers.cookie?.includes('harness-cards-preview=tool-cards-dec09')) {
            response.statusCode = 403;
            response.end('Token required');
            return;
          }
          if (token) response.setHeader('Set-Cookie', 'harness-cards-preview=tool-cards-dec09; Path=/; HttpOnly; SameSite=Lax');
          response.setHeader('x-tool-cards-root', root);
          next();
        });
      },
    },
    {
      name: 'tool-card-mocks',
      enforce: 'pre',
      resolveId(id, importer) {
        if (importer?.includes('packages/kimi-swarm/src/ui/') &&
            (mocked.has(id) || id.includes('/service.ts') || id.includes('/tabs/'))) return mock;
        if (importer?.includes('packages/ui-markdown/src/MarkdownCodeBlock.vue') &&
            ['@harness/ui-di', '@harness/ui-workbench', '@harness/ui-notifications'].includes(id)) return mock;
      },
    },
    vue(),
    UnoCSS({ configFile: resolve(root, 'apps/web/uno.config.ts'), inspector: false }),
  ],
  server: { host: '127.0.0.1', port, strictPort: true, watch: null },
  optimizeDeps: { noDiscovery: true },
  appType: 'spa',
});
await server.listen();

import { createServer } from 'vite-plus';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'node:path';
const root = process.cwd();
const mock = resolve(root, 'tests/workbench/fixtures/agent-tools-round3/mock.ts');
const server = await createServer({ root, plugins: [{ name: 'tool-fixture', enforce: 'pre', configureServer(server) { server.middlewares.use((req, res, next) => { if (req.url.includes('token=agent-tools-round3')) res.setHeader('Set-Cookie', 'tool_fixture=agent-tools-round3; Path=/; HttpOnly; SameSite=Strict'); if (!req.url.includes('token=agent-tools-round3') && !req.headers.cookie?.includes('tool_fixture=agent-tools-round3')) { res.statusCode = 403; res.end('Token required'); return; } next(); }); }, resolveId(id, importer) { if ((importer?.includes('packages/kimi-swarm/src/ui/') || importer?.endsWith('/subagent/src/ui/AgentMailMessageView.vue')) && (id.startsWith('@harness/') || id.includes('/service.ts') || id === '../types.ts')) return mock; } }, vue()], optimizeDeps: { noDiscovery: true }, server: { host: '127.0.0.1', port: 28654, strictPort: true } });
await server.listen();

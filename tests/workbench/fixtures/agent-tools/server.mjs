import {createServer} from 'vite-plus';
import vue from '@vitejs/plugin-vue';
import {resolve} from 'node:path';
const root=process.cwd();
const mock=resolve(root,'tests/workbench/fixtures/agent-tools/mock.ts');
const server=await createServer({root, plugins:[{name:'fixture-mocks',enforce:'pre',resolveId(id,importer){if(importer?.includes('packages/kimi-swarm/src/ui/')&&(id.startsWith('@harness/')||id.includes('/service.ts')||id.includes('/tabs/'))) return mock;}},vue()],server:{host:'127.0.0.1',port:28634,strictPort:true},optimizeDeps:{noDiscovery:true},appType:'spa'});
server.middlewares.use((req,res,next)=>{if(!req.url.includes('token=agent-tools')&&!req.headers.referer?.includes('token=agent-tools')){res.statusCode=403;res.end('Token required');return;}next()});
await server.listen();

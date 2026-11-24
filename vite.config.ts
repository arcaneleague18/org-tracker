import { defineConfig, loadEnv } from 'vite';
declare const process: { cwd: () => string; env: Record<string, string | undefined> };
import react from '@vitejs/plugin-react';
import githubHandler from './api/github';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const proxyEnv = {
    GITHUB_TOKEN: env.GITHUB_TOKEN || process.env.GITHUB_TOKEN,
    DASHBOARD_PASSWORD: env.DASHBOARD_PASSWORD || process.env.DASHBOARD_PASSWORD,
    VITE_GITHUB_ORG: env.VITE_GITHUB_ORG || process.env.VITE_GITHUB_ORG
  };
  return {
  plugins: [react(), {
    name: 'local-api-proxy',
    configureServer(server) {
      server.middlewares.use('/api/github', (req: any, res: any) => {
        const url = new URL(req.url || '/', 'http://localhost');
        req.query = { path: url.searchParams.get('path') };
        res.status = (code: number) => { res.statusCode = code; return res; };
        res.json = (data: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); };
        res.send = (data: string) => res.end(data);
        void githubHandler(req, res, proxyEnv);
      });
    }
  }],
  server: { port: 3000 }
  };
});

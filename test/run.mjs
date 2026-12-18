/**
 * Test runner: bundles each *.test.js with esbuild (the app source uses bundler-style
 * imports), swaps @forge/api, @forge/kvs, @forge/llm, @forge/react and @forge/bridge for
 * in-memory fakes, then runs node:test.
 */
import { build } from 'esbuild';
import { readdirSync, mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(dir, '.build');
rmSync(out, { recursive: true, force: true });
mkdirSync(out);

const fakes = {
  name: 'forge-fakes',
  setup(b) {
    b.onResolve({ filter: /^@forge\/api$/ }, () => ({ path: path.join(dir, 'mocks/forge-api.js') }));
    b.onResolve({ filter: /^@forge\/kvs$/ }, () => ({ path: path.join(dir, 'mocks/forge-kvs.js') }));
    b.onResolve({ filter: /^@forge\/llm$/ }, () => ({ path: path.join(dir, 'mocks/forge-llm.js') }));
    b.onResolve({ filter: /^@forge\/react$/ }, () => ({ path: path.join(dir, 'mocks/forge-react.js') }));
    b.onResolve({ filter: /^@forge\/bridge$/ }, () => ({ path: path.join(dir, 'mocks/forge-bridge.js') }));
  },
};

const files = readdirSync(dir).filter((f) => f.endsWith('.test.js'));
for (const f of files) {
  await build({
    entryPoints: [path.join(dir, f)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(out, f.replace('.js', '.cjs')),
    plugins: [fakes],
    jsx: 'automatic',
    loader: { '.jsx': 'jsx' },
    logLevel: 'error',
  });
}
const res = spawnSync(process.execPath, ['--test', ...files.map((f) => path.join(out, f.replace('.js', '.cjs')))], { stdio: 'inherit', env: { ...process.env, NT_LOCK_SETTLE_MS: process.env.NT_LOCK_SETTLE_MS ?? '5' } });
process.exit(res.status ?? 1);

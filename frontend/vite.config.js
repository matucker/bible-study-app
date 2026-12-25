import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, searchForWorkspaceRoot } from 'vite';
import { buildBibles } from './offline/buildBibles.js';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [
    react({ }),
    {
      name: 'offline-startup',
      apply: 'build',
      writeBundle({ dir }, bundle) {
        buildBibles(dir);
        // Follow only the entry's static imports. PDF export stays online.
        const files = new Set(['index.html', 'logo.svg']);
        function visit(chunk) {
          if (files.has(chunk.fileName)) return;
          files.add(chunk.fileName);
          for (const css of chunk.viteMetadata.importedCss) files.add(css);
          for (const name of chunk.imports) visit(bundle[name]);
        }
        visit(Object.values(bundle).find(chunk => chunk.isEntry && chunk.name === 'index'));
        const assets = {};
        for (const file of files) {
          const data = readFileSync(join(dir, file));
          assets['/' + file] = 'sha256-' + createHash('sha256').update(data).digest('base64');
        }
        const source = readFileSync(new URL('./offline-worker.js', import.meta.url), 'utf8');
        const version = createHash('sha256').update(source).update(JSON.stringify(assets)).digest('hex');
        writeFileSync(join(dir, 'offline-worker.js'),
          'const version = "' + version + '", assets = ' + JSON.stringify(assets) + ';\n' + source);
      },
    },
  ],
  optimizeDeps: {
    include: ['@react-pdf/renderer'],
  },
  server: {
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd()), fileURLToPath(new URL('../backend/src/services/explicitScripture.mjs', import.meta.url))],
    },
    proxy: {
      '/api': 'http://localhost:8088',
    },
  },
});

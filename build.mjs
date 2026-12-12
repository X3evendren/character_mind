import { build } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
await mkdir('desktop', { recursive: true })
const common = {
  bundle: true,
  minify: true,
  legalComments: 'eof',
  metafile: true,
  logLevel: 'warning',
}
const [ui, main] = await Promise.all([
  build({
    ...common,
    entryPoints: ['ui/app.jsx'],
    outfile: 'desktop/ui.js',
    jsx: 'automatic',
    platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
  build({
    ...common,
    entryPoints: ['src/text-runtime.mjs'],
    outfile: 'desktop/core.mjs',
    platform: 'node',
    format: 'esm',
    target: 'node22',
    banner: {
      js: 'import {createRequire as __cmReq} from "node:module";const require=__cmReq(import.meta.url);',
    },
  }),
])
await writeFile(
  'desktop/inputs.json',
  JSON.stringify([...Object.keys(ui.metafile.inputs), ...Object.keys(main.metafile.inputs)]),
)

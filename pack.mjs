import { cp, copyFile, mkdir, mkdtemp, writeFile, readFile, readdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
// Electron 45 fetches dist lazily; npm ci alone only provides the installer.
await import('electron')
const dir = await mkdtemp('Windows-text-dev-'),
  app = join(dir, 'resources', 'app')
await mkdir(app, { recursive: true })
await cp('node_modules/electron/dist', dir, {
  recursive: true,
  filter: (f) => !f.endsWith('default_app.asar'),
})
await rename(join(dir, 'electron.exe'), join(dir, 'Character Mind.exe'))
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
await writeFile(
  join(app, 'package.json'),
  JSON.stringify({
    name: pkg.name,
    productName: pkg.productName,
    version: pkg.version,
    main: 'main.cjs',
  }),
)
for (const f of [
  'main.cjs',
  'index.html',
  'bridge.cjs',
  'ui.css',
  'ui.js',
  'core.mjs',
  'flash.cjs',
  'flash.html',
  'flash.js',
])
  await copyFile(join('desktop', f), join(app, f))
const input = JSON.parse(await readFile('desktop/inputs.json', 'utf8'))
const modules = new Set(
  input.map((f) => f.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1]).filter(Boolean),
)
let notices = 'Character Mind | Third-party software\n'
for (const mod of [...modules, 'node_modules/electron']) {
  const p = JSON.parse(await readFile(join(mod, 'package.json'), 'utf8'))
  const files = (await readdir(mod)).filter((f) => /^(LICEN[CS]E|COPYING|NOTICE)(\..*)?$/i.test(f))
  notices += '\n\n' + p.name + ' ' + p.version + ' — ' + p.license + '\n'
  for (const f of files)
    if ((await stat(join(mod, f))).isFile()) notices += await readFile(join(mod, f), 'utf8')
  if (!files.length && p.name.startsWith('@earendil-works/') && p.license === 'MIT')
    notices += await readFile('LICENSE.pi', 'utf8')
  else if (!files.length) throw Error('Licence missing: ' + mod)
}
await writeFile(join(dir, 'THIRD-PARTY-NOTICES.txt'), notices)
console.log(dir, '| Windows x64 | bundled', modules.size, 'packages')

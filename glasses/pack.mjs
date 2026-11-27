// Builds the Even Hub package:  MORA_API=https://your.server npm run pack
//
// It refuses to write a package that points anywhere but that server, carries source maps,
// hidden files or anything shaped like a secret, or claims an app version the SDK cannot run on.
// The development manifest keeps localhost for the simulator; the package never does.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

const here = new URL('.', import.meta.url).pathname
const fail = message => {
  console.error(`pack: ${message}`)
  process.exit(1)
}

const api = process.env.MORA_API ?? ''
if (!/^https:\/\/[a-z0-9.-]+$/.test(api)) fail('set MORA_API to the production origin, e.g. https://mora.example (https, no path)')

const manifest = JSON.parse(readFileSync(join(here, 'app.json'), 'utf8'))
const network = manifest.permissions.find(p => p.name === 'network')
if (!network?.whitelist.includes(api)) fail(`${api} is not in app.json's network whitelist`)
const production = {
  ...manifest,
  permissions: manifest.permissions.map(p => (p === network ? { ...p, whitelist: [api] } : p)),
}

const dist = join(here, 'dist')
rmSync(dist, { recursive: true, force: true })
execFileSync('npx', ['vite', 'build', '--logLevel', 'warn'], { cwd: here, stdio: 'inherit', env: { ...process.env, VITE_MORA_API: api } })

const files = []
const walk = dir => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path)
    else files.push(relative(dist, path))
  }
}
walk(dist)
const SECRET = /\d{8,10}:[A-Za-z0-9_-]{35}|sk-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|"refresh_token"|client_secret/
for (const file of files) {
  if (file.split('/').some(part => part.startsWith('.'))) fail(`hidden file in the package: ${file}`)
  if (!/\.(html|js|css|png|svg|woff2?)$/.test(file)) fail(`unexpected file in the package: ${file}`)
  const text = readFileSync(join(dist, file), 'utf8')
  if (SECRET.test(text)) fail(`${file} contains something shaped like a secret`)
  if (/localhost|127\.0\.0\.1/.test(text)) fail(`${file} still points at a local server`)
}
if (!files.includes('index.html')) fail('no index.html in the build')
if (!files.some(f => f.endsWith('.js') && readFileSync(join(dist, f), 'utf8').includes(api))) fail(`the bundle does not call ${api}`)

const sdk = JSON.parse(readFileSync(join(here, 'node_modules/@evenrealities/even_hub_sdk/package.json'), 'utf8')).version
const work = mkdtempSync(join(tmpdir(), 'mora-pack-'))
const manifestPath = join(work, 'app.json')
writeFileSync(manifestPath, `${JSON.stringify(production, null, 2)}\n`)
const output = join(here, `mora-${manifest.version}.ehpk`)
const report = JSON.parse(
  execFileSync('npx', ['evenhub', 'pack', manifestPath, dist, '-o', output, '--sdk-ver', sdk, '--json'], { cwd: here, encoding: 'utf8' }),
)
rmSync(work, { recursive: true, force: true })
// A package that fails a check below must not be left behind to be uploaded by mistake.
const reject = message => {
  rmSync(output, { force: true })
  fail(message)
}
if (!report.ok) reject(`evenhub pack failed: ${JSON.stringify(report)}`)
// The packer raises min_app_version when the manifest claims an app the SDK cannot run on.
// That means the manifest is wrong, so fix it there rather than ship a quiet correction.
if (report.min_app_version !== manifest.min_app_version) {
  reject(`SDK ${sdk} needs app ${report.min_app_version}; app.json says ${manifest.min_app_version}`)
}
if (report.package_id !== manifest.package_id || report.version !== manifest.version) reject('the package does not match app.json')

const bytes = readFileSync(output)
console.log(`${relative(process.cwd(), output)}  ${bytes.length} bytes`)
console.log(`package ${report.package_id} ${report.version} · SDK ${sdk} · app ${report.min_app_version}+ · talks only to ${api}`)
console.log(`sha256 ${createHash('sha256').update(bytes).digest('hex')}`)

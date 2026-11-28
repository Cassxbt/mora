// Builds the judge site into site/dist. Every number on the page comes from running the code:
// the evaluation from eval/score.ts, the test counts from `npm test`, the commit from git.
//   MORA_HOST=moralens.xyz MORA_BOT=bot_username npm run build:site
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { marked } from 'marked'
import { rows, totals } from '../eval/score.ts'
import { scene } from './src/demo.ts'
import { dayHtml, daysHtml, phoneHtml, totalsHtml } from './src/render.ts'

const root = new URL('..', import.meta.url).pathname
const site = new URL('.', import.meta.url).pathname
const dist = `${site}dist`

function testCounts(): { server: number; glasses: number } {
  const run = spawnSync('npm', ['test'], { cwd: root, encoding: 'utf8' })
  const passes = [...run.stdout.matchAll(/^# pass (\d+)$/gm)].map(m => Number(m[1]))
  const failed = [...run.stdout.matchAll(/^# fail (\d+)$/gm)].some(m => Number(m[1]) > 0)
  if (run.status !== 0 || failed || passes.length !== 2) throw new Error('npm test must pass before the site is built')
  return { server: passes[0], glasses: passes[1] }
}

const scored = rows()
const t = totals(scored)
const demo = scene(20)
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const tests = testCounts()
const host = process.env.MORA_HOST
if (!host) throw new Error('MORA_HOST is required')
const values: Record<string, string> = {
  revision: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  origin: `https://${host}`,
  botLink: `https://t.me/${process.env.MORA_BOT ?? 'MoraSalonBot'}?start=book`,
  days: String(t.days),
  correct: String(t.correct),
  needless0: String(t.needless[0]),
  needless1: String(t.needless[1]),
  pastClosing0: String(t.pastClosing[0]),
  pastClosing1: String(t.pastClosing[1]),
  tests: String(tests.server + tests.glasses),
  serverTests: String(tests.server),
  glassesTests: String(tests.glasses),
  heroLens: escape(demo.lens),
  heroAria: escape(`Mora on the Even G2 lens: ${demo.lens.replace(/\n+/g, '. ')}`),
  demoLens: escape(demo.lens),
  demoDay: dayHtml(demo),
  demoPhone: phoneHtml(demo),
  totalsRows: totalsHtml(t),
  dayRows: daysHtml(scored),
  // The privacy page is the repository's PRIVACY.md, so the site can never say something else.
  privacyBody: await marked.parse(readFileSync(`${root}docs/PRIVACY.md`, 'utf8')),
  termsBody: await marked.parse(readFileSync(`${root}docs/TERMS.md`, 'utf8')),
}

rmSync(dist, { recursive: true, force: true })
mkdirSync(`${dist}/assets`, { recursive: true })
await build({
  entryPoints: { home: `${site}src/home.ts`, proof: `${site}src/proof.ts`, try: `${site}src/try.ts` },
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  outdir: `${dist}/assets`,
  logLevel: 'warning',
})
for (const page of ['index.html', 'proof.html', 'try.html', 'privacy.html', 'terms.html']) {
  const html = readFileSync(`${site}${page}`, 'utf8').replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    if (!(key in values)) throw new Error(`${page}: no value for {{${key}}}`)
    return values[key]
  })
  writeFileSync(`${dist}/${page}`, html)
}
cpSync(`${site}styles.css`, `${dist}/styles.css`)
cpSync(`${root}docs/evidence`, `${dist}/evidence`, { recursive: true })
for (const icon of ['mora-icon.svg', 'favicon-32.png', 'apple-touch-icon.png']) cpSync(`${root}assets/brand/${icon}`, `${dist}/${icon}`)
cpSync(`${root}assets/cover.png`, `${dist}/og.png`)
console.log(`site/dist built: ${t.correct}/${t.days} days, ${values.tests} tests, commit ${values.revision}`)

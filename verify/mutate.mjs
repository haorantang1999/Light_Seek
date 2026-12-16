// Minimal single-edit mutation runner for verify/attachment-policy.check.mjs
// Mirrors the 100x `verify mutate` idea: plant one defect in a copy of the
// covered code, run the property check, restore the file, and report survivors.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const check = resolve(root, 'verify/attachment-policy.check.mjs')
const loader = resolve(root, 'tests/ts-loader.mjs')
const mutations = [
  {
    id: 'requestPrep-and-instead-of-or',
    file: 'src/services/chat/runtime/requestPrep.ts',
    from: '  !fileNeedsVision(providerId, model, fileName) || modelSupportsVision(model, providerId)',
    to: '  !fileNeedsVision(providerId, model, fileName) && modelSupportsVision(model, providerId)',
  },
  {
    id: 'requestPrep-drop-vision-requirement',
    file: 'src/services/chat/runtime/requestPrep.ts',
    from: '  !fileNeedsVision(providerId, model, fileName) || modelSupportsVision(model, providerId)',
    to: '  !fileNeedsVision(providerId, model, fileName) || true',
  },
  {
    id: 'requestPrep-files-provider-pdf-as-text',
    file: 'src/services/chat/runtime/requestPrep.ts',
    from: '  const pdfAsText = !provider.files && shouldExtractPdfText(providerId, model)',
    to: '  const pdfAsText = shouldExtractPdfText(providerId, model)',
  },
  {
    id: 'settings-vision-checks-text-modality',
    file: 'src/services/settings.ts',
    from: "  return getModelSpec(pid, id, fetched).inputModalities.includes('image')",
    to: "  return getModelSpec(pid, id, fetched).inputModalities.includes('text')",
  },
  {
    id: 'providers-v4-pro-vision-enabled',
    file: 'src/config/providers.ts',
    from: "{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', vision: false, serverTools: false },",
    to: "{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', vision: true, serverTools: false },",
  },
]

const report = []
let killed = 0
for (const mutation of mutations) {
  const path = resolve(root, mutation.file)
  const original = readFileSync(path, 'utf8')
  const occurrences = original.split(mutation.from).length - 1
  if (occurrences !== 1) {
    report.push(`INVALID ${mutation.id}: expected 1 match, found ${occurrences}`)
    continue
  }
  let result
  try {
    writeFileSync(path, original.replace(mutation.from, mutation.to))
    result = spawnSync(process.execPath, ['--import', loader, check], { cwd: root, encoding: 'utf8' })
  } finally {
    writeFileSync(path, original)
  }
  const failed = result.status !== 0 || /FAIL /.test(result.stdout ?? '')
  if (failed) killed += 1
  const verdict = failed ? 'killed' : 'SURVIVED'
  const detail = `${(result.stdout ?? '').split('\n').find((line) => line.startsWith('FAIL ')) ?? ''}`
  report.push(`${verdict} ${mutation.id}${detail ? ` :: ${detail.slice(0, 180)}` : ''}`)
}
const summary = [
  'Attachment admission policy mutation report (verify/attachment-policy.check.mjs)',
  `planted ${mutations.length}, killed ${killed}, survived ${mutations.length - killed}`,
  ...report,
]
const text = summary.join('\n') + '\n'
mkdirSync(resolve(root, 'verify/mutation'), { recursive: true })
writeFileSync(resolve(root, 'verify/mutation/attachment-policy.txt'), text)
process.stdout.write(text)

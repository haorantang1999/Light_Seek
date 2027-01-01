import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  PROVIDERS,
  getModelSpec,
  getProvider,
  modelSupportsSearch,
  modelSupportsServerTools,
  modelThinkingMode,
} from '../src/config/providers.js'
import { EFFORTS, modelSupportsVision, useSettings } from '../src/services/settings.js'
import {
  fileAllowedForModel,
  fileNeedsVision,
  shouldExtractPdfText,
} from '../src/services/chat/runtime/requestPrep.js'
import { needsVision } from '../src/services/attachments.js'
import {
  ensureApiKey,
  useSettingsDialog,
} from '../src/components/settings/settingsDialogState.js'
import { isSafePublicUrl } from '../src/services/urlPrefetch.js'
import {
  appendBranch,
  getVisibleMessages,
  normalizeSession,
  selectVersion,
} from '../src/services/chat/branches.js'
import { toSessionFile } from '../src/services/chat/history/toArchive.js'
import { readSessionFile } from '../src/services/chat/history/schema.js'
import { toLocalSession } from '../src/services/chat/history/toLocal.js'
import { getContextRounds, toRequestMessages } from '../src/services/chat/reply.js'
import { cleanGeneratedTitle } from '../src/services/chat/runtime/titleService.js'
import { ServerSentEventDecoder } from '../src/services/api/sse.js'
import type { AssistantMessage, Message, Session, UserMessage } from '../src/services/chat/types.js'

/**
 * Property checks written with the 100x properties procedure:
 * state/transitions/preconditions/postconditions/invariants/liveness claims
 * are expressed as things that can be false, and checked over the real code.
 */

const makeRng = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}

describe('property: provider & attachment capability matrix (exhaustive)', () => {
  it('keeps provider configs self-consistent and declarative capability flags consistent', () => {
    const providerIds = new Set<string>()
    for (const provider of PROVIDERS) {
      assert.equal(providerIds.has(provider.id), false, `duplicate provider ${provider.id}`)
      providerIds.add(provider.id)
      if (provider.models.length > 0) {
        assert.ok(
          provider.models.some((model) => model.id === provider.defaultModel),
          `${provider.id} default model must exist`
        )
      } else {
        assert.equal(
          provider.defaultModel,
          '',
          `${provider.id} without presets must have empty defaultModel`
        )
        assert.ok(provider.modelsUrl, `${provider.id} without presets must define modelsUrl`)
      }
      const modelIds = new Set(provider.models.map((model) => model.id))
      assert.equal(modelIds.size, provider.models.length, `${provider.id} duplicate model ids`)
      for (const effort of EFFORTS) {
        assert.equal(typeof provider.effortMap[effort], 'string', `${provider.id} effort ${effort}`)
      }
      for (const model of provider.models) {
        assert.equal(model.id.trim(), model.id)
        assert.ok(model.id.length > 0)
        assert.equal(typeof modelSupportsServerTools(provider.id, model.id), 'boolean')
        assert.equal(typeof modelSupportsSearch(provider.id, model.id), 'boolean')
        assert.ok(['toggle', 'forced', 'none'].includes(modelThinkingMode(provider.id, model.id)))
        const spec = getModelSpec(provider.id, model.id)
        assert.equal(spec.id, model.id)
        assert.equal(spec.source, 'preset')
        // declarative vision:false must never advertise image/pdf modalities
        if (model.vision === false) {
          assert.equal(spec.inputModalities.includes('image'), false)
          assert.equal(spec.inputModalities.includes('pdf'), false)
        }
        if (spec.inputModalities.includes('image')) {
          assert.equal(modelSupportsVision(model.id, provider.id), true)
        }
        if (spec.inputModalities.includes('pdf')) {
          assert.equal(modelSupportsVision(model.id, provider.id), true)
        }
      }
    }
  })

  it('keeps the default and scopes each text-only preset to its Chat Completions path', () => {
    assert.equal(getProvider('').id, 'deepseek')
    const caps = JSON.parse(readFileSync('src-tauri/capabilities/default.json', 'utf8'))
    const { allow } = caps.permissions.find(
      (entry: { identifier?: string }) => entry.identifier === 'http:default'
    )
    for (const id of ['cheaper-inference', 'freeai']) {
      const provider = getProvider(id)
      const base = provider.openai!.base
      const origin = new URL(base).origin
      assert.deepEqual(
        allow.filter(({ url }: { url: string }) => url.startsWith(origin)),
        [{ url: `${base}/chat/completions` }]
      )
      assert.equal(provider.modelsUrl, null)
      for (const model of provider.models) {
        assert.equal(modelSupportsSearch(id, model.id), false)
        assert.equal(fileAllowedForModel(id, model.id, 'photo.png'), false)
        assert.equal(shouldExtractPdfText(id, model.id), true)
      }
    }
  })

  it('applies one attachment admission policy across every provider × model × file kind', () => {
    const files = ['photo.png', 'paper.pdf', 'notes.txt', 'unknown.bin']
    for (const provider of PROVIDERS) {
      for (const model of provider.models) {
        const pdfAsText = !provider.files && shouldExtractPdfText(provider.id, model.id)
        const vision = modelSupportsVision(model.id, provider.id)
        for (const name of files) {
          const expectedNeedsVision = needsVision(name, pdfAsText)
          const expectedAllowed = !expectedNeedsVision || vision
          assert.equal(
            fileNeedsVision(provider.id, model.id, name),
            expectedNeedsVision,
            `${provider.id}/${model.id}/${name} needsVision`
          )
          assert.equal(
            fileAllowedForModel(provider.id, model.id, name),
            expectedAllowed,
            `${provider.id}/${model.id}/${name} allowed`
          )
          if (name.endsWith('.txt') || name.endsWith('.bin')) {
            assert.equal(fileAllowedForModel(provider.id, model.id, name), true)
          }
        }
      }
    }
  })

  it('matches concrete vision / PDF expectations that used to disagree between UI and runtime', () => {
    // GLM 5.3 is text-only but PDFs are extracted to text client-side; the UI gate must allow them
    assert.equal(fileAllowedForModel('glm', 'glm-5.3', 'paper.pdf'), true)
    assert.equal(fileAllowedForModel('glm', 'glm-5.3', 'photo.png'), false)
    assert.equal(fileAllowedForModel('glm', 'glm-5.4', 'paper.pdf'), true)
    assert.equal(fileAllowedForModel('glm', 'glm-5.4', 'photo.png'), true)
    // DeepSeek V4 Pro is text-only and uses Files API; PDFs/images are blocked locally
    assert.equal(fileAllowedForModel('deepseek', 'deepseek-v4-pro', 'paper.pdf'), false)
    assert.equal(fileAllowedForModel('deepseek', 'deepseek-v4-pro', 'photo.png'), false)
    assert.equal(fileAllowedForModel('deepseek', 'deepseek-flash', 'paper.pdf'), true)
    assert.equal(fileAllowedForModel('deepseek', 'deepseek-flash', 'photo.png'), true)
    // Qwen is an OpenAI-compatible channel: PDFs always go as extracted text
    for (const model of getProvider('qwen').models) {
      assert.equal(fileNeedsVision('qwen', model.id, 'paper.pdf'), false)
      assert.equal(fileAllowedForModel('qwen', model.id, 'paper.pdf'), true)
    }
  })

  it('resolves default-model vision per requested provider instead of borrowing the selected model', () => {
    const prev = useSettings.getState()
    try {
      useSettings.setState({ providerId: 'deepseek', model: 'deepseek-v4-pro' })
      // With providerId given and no modelId, the provider default is used even if selected model belongs elsewhere
      assert.equal(modelSupportsVision(undefined, 'glm'), true) // glm default glm-5.4 has vision
      // Selected model of the current provider still wins when no providerId override
      assert.equal(modelSupportsVision(), false)
    } finally {
      useSettings.setState({ providerId: prev.providerId, model: prev.model })
    }
  })
})

describe('property: settings dialog routes API key requests to the section holding the field', () => {
  it('ensureApiKey opens the general section (where ApiKeyField lives) when no key is set', () => {
    const prevApiKey = useSettings.getState().apiKey
    const prevDialog = useSettingsDialog.getState()
    try {
      useSettings.setState({ apiKey: null })
      useSettingsDialog.setState({ open: false, section: 'data' })
      assert.equal(ensureApiKey(), false)
      assert.equal(useSettingsDialog.getState().open, true)
      assert.equal(useSettingsDialog.getState().section, 'general')

      useSettings.setState({ apiKey: 'sk-test' })
      assert.equal(ensureApiKey(), true)
      assert.equal(useSettingsDialog.getState().section, 'general')
    } finally {
      useSettings.setState({ apiKey: prevApiKey })
      useSettingsDialog.setState(prevDialog)
    }
  })
})

describe('property: URL prefetch SSRF guard', () => {
  it('blocks loopback, private, link-local, mapped IPv6 and special hostnames', () => {
    const blocked = [
      'http://localhost:8080/secret',
      'http://localhost./x',
      'http://foo.localhost/x',
      'http://printer.local/',
      'http://127.0.0.1/admin',
      'http://127.1/',
      'http://2130706433/',
      'http://10.0.0.5/',
      'http://172.16.0.1/',
      'http://172.31.255.255/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/',
      'http://100.127.255.255/',
      'http://0.0.0.0/',
      'http://224.0.0.1/',
      'http://255.255.255.255/',
      'http://[::]/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
      'http://[::ffff:10.0.0.1]/',
      'http://[fc00::1]/',
      'http://[fd12:3456::1]/',
      'http://[fe80::1]/',
      'http://[fec0::1]/',
      'http://[ff02::1]/',
      'https://user:pass@example.com/',
      'file:///C:/Windows/System32',
      'javascript:alert(1)',
    ]
    for (const url of blocked) {
      assert.equal(isSafePublicUrl(url), false, `should block ${url}`)
    }
  })

  it('allows ordinary public hosts and public IP literals', () => {
    const allowed = [
      'https://github.com/haorantang1999/Light_Seek',
      'https://example.com/docs/intro.html',
      'http://8.8.8.8/',
      'http://172.32.0.1/',
      'http://[2606:4700:4700::1111]/',
      'http://[::ffff:8.8.8.8]/',
    ]
    for (const url of allowed) {
      assert.equal(isSafePublicUrl(url), true, `should allow ${url}`)
    }
  })
})

describe('property: branch tree invariants', () => {
  it('keeps parent/child links valid and visible path alternating after random edits', () => {
    const rnd = makeRng(20261216)
    const pick = <T,>(items: T[]): T => items[Math.floor(rnd() * items.length)]
    let counter = 0
    const uid = () => `m${counter++}`
    const makeUser = (): UserMessage => ({
      id: uid(),
      role: 'user',
      content: 'q',
      files: [],
      createdAt: counter,
    })
    const makeAssistant = (): AssistantMessage => ({
      id: uid(),
      role: 'assistant',
      createdAt: counter,
      model: 'deepseek-flash',
      prefix: true,
      status: 'done',
      blocks: [{ type: 'text', text: 'a' }],
    })
    const assertTree = (session: Session) => {
      const byId = new Map(session.messages.map((message) => [message.id, message]))
      assert.equal(byId.size, session.messages.length, 'message ids are unique')
      for (const message of session.messages) {
        if (message.parentId !== null && message.parentId !== undefined) {
          const parent = byId.get(message.parentId)
          assert.ok(parent, 'parent exists')
          assert.notEqual(parent.role, message.role, 'roles alternate between parent and child')
        }
        if (message.selectedChildId !== null && message.selectedChildId !== undefined) {
          const child = byId.get(message.selectedChildId)
          assert.ok(child, 'selected child exists')
          assert.equal(child.parentId, message.id, 'selected child points back to parent')
        }
      }
      const visible = getVisibleMessages(session)
      visible.forEach((message, index) => {
        assert.equal(message.role, index % 2 === 0 ? 'user' : 'assistant')
      })
      if (visible.length > 0) {
        assert.equal(visible[0].parentId ?? null, null)
      }
    }

    let session: Session = {
      id: 's',
      title: '',
      createdAt: 0,
      updatedAt: 0,
      messages: [],
      rootMessageId: null,
    }
    for (let step = 0; step < 400; step += 1) {
      const visible = getVisibleMessages(session)
      const action = rnd()
      if (action < 0.4) {
        const parentId = visible.at(-1)?.id ?? null
        const next = visible.at(-1)
        const batch: Message[] = []
        if (!next) {
          batch.push(makeUser(), makeAssistant())
        } else if (next.role === 'user') {
          batch.push(makeAssistant())
        } else {
          batch.push(makeUser(), makeAssistant())
        }
        session = appendBranch(session, parentId, batch)
      } else if (action < 0.65 && visible.length > 0) {
        const target = visible[Math.floor(rnd() * visible.length)]
        session =
          target.role === 'user'
            ? appendBranch(session, target.id, [makeAssistant()])
            : appendBranch(session, target.id, [makeUser(), makeAssistant()])
      } else if (action < 0.9 && session.messages.length > 0) {
        session = selectVersion(session, pick(session.messages).id)
      } else {
        session = normalizeSession(session)
      }
      assertTree(session)
    }
  })
})

describe('property: archive round-trip preserves the visible conversation', () => {
  it('exports, validates and re-imports randomly branched sessions without losing visible text', () => {
    const rnd = makeRng(778899)
    let counter = 0
    const uid = () => `m${counter++}`
    for (let trial = 0; trial < 120; trial += 1) {
      let session: Session = {
        id: 's',
        title: 'T',
        createdAt: 1000,
        updatedAt: 2000,
        messages: [],
        rootMessageId: null,
      }
      const branches = 1 + Math.floor(rnd() * 3)
      for (let step = 0; step < branches * 3; step += 1) {
        const visible = getVisibleMessages(session)
        const user: UserMessage = {
          id: uid(),
          role: 'user',
          content: rnd() < 0.15 ? '' : `question ${step}`,
          files:
            rnd() < 0.25
              ? [
                  {
                    id: `f${step}`,
                    serverId: null,
                    name: 'pic.png',
                    size: 12,
                    isImage: true,
                    mimeType: 'image/png',
                  },
                ]
              : [],
          createdAt: 1000 + step,
        }
        const assistant: AssistantMessage = {
          id: uid(),
          role: 'assistant',
          createdAt: 1000 + step,
          model: 'deepseek-flash',
          prefix: true,
          status: rnd() < 0.15 ? 'error' : 'done',
          blocks: [{ type: 'text', text: rnd() < 0.15 ? '' : `answer ${step}` }],
          ...(rnd() < 0.2 ? { stopReason: 'max_tokens' as const } : {}),
          ...(rnd() < 0.1 ? { stopReason: 'refusal' as const } : {}),
        }
        const parentId = visible.at(-1)?.id ?? null
        session = appendBranch(session, parentId, [user, assistant])
      }
      const before = getVisibleMessages(session)
      const exported = toSessionFile(session, () => null)
      const parsed = readSessionFile(JSON.parse(JSON.stringify(exported)))
      const imported = toLocalSession(parsed).session
      const after = getVisibleMessages(imported)
      assert.equal(after.length, before.length)
      assert.equal(imported.title, session.title)
      for (let index = 0; index < before.length; index += 1) {
        const a = before[index]
        const b = after[index]
        assert.equal(b.role, a.role)
        if (a.role === 'user' && b.role === 'user') {
          assert.equal(b.content, a.content)
          assert.deepEqual(
            b.files.map((file) => [file.id, file.name, file.isImage]),
            a.files.map((file) => [file.id, file.name, file.isImage])
          )
        }
        if (a.role === 'assistant' && b.role === 'assistant') {
          const textOf = (message: AssistantMessage) =>
            message.blocks.map((block) => (block.type === 'text' && !block.isTemplate ? block.text : '')).join('')
          // 安全拒绝的模型正文按协议在导入时丢弃，只保留模板提示
          assert.equal(textOf(b), a.stopReason === 'refusal' ? '' : textOf(a))
        }
      }
    }
  })
})

describe('property: request message construction', () => {
  it('only includes usable rounds and keeps roles alternating', () => {
    const rnd = makeRng(424242)
    let counter = 0
    const uid = () => `m${counter++}`
    for (let trial = 0; trial < 250; trial += 1) {
      const history: Message[] = []
      for (let round = 0; round < 5; round += 1) {
        const user: UserMessage = {
          id: uid(),
          role: 'user',
          content: `u${round}`,
          files: [],
          createdAt: round,
        }
        const reply: AssistantMessage = {
          id: uid(),
          role: 'assistant',
          createdAt: round,
          model: 'deepseek-flash',
          prefix: true,
          status: rnd() < 0.25 ? 'error' : 'done',
          blocks: [{ type: 'text', text: rnd() < 0.2 ? '' : `a${round}` }],
          ...(rnd() < 0.15 ? { stopReason: 'refusal' as const } : {}),
          ...(rnd() < 0.3 ? { latestReminder: `r${Math.floor(rnd() * 2)}` } : {}),
        }
        history.push(user, reply)
      }
      const rounds = getContextRounds(history)
      for (const [, reply] of rounds) {
        assert.notEqual(reply.status, 'error')
        assert.notEqual(reply.stopReason, 'refusal')
        assert.notEqual(reply.blocks.map((b) => (b.type === 'text' ? b.text : '')).join(''), '')
      }
      const question: UserMessage = {
        id: uid(),
        role: 'user',
        content: 'now',
        files: [],
        createdAt: 99,
      }
      const messages = toRequestMessages(history, question, undefined, false, 'fresh')
      const withoutReminders = messages.filter((message) => message.role !== 'latest_reminder')
      withoutReminders.forEach((message, index) => {
        assert.equal(message.role, index % 2 === 0 ? 'user' : 'assistant')
      })
      assert.deepEqual(withoutReminders.at(-1), { role: 'user', content: 'now' })
      for (let index = 1; index < messages.length; index += 1) {
        assert.notEqual(
          messages[index].role,
          messages[index - 1].role,
          'adjacent messages must not share a role'
        )
      }
    }
  })
})

describe('property: cleanGeneratedTitle invariants', () => {
  it('is idempotent, bounded to 40 chars, and strips wrapping quotes/punctuation', () => {
    const rnd = makeRng(31337)
    const alphabet = ['a', 'B', ' ', '中', '文', '"', '「', '」', '《', '》', '。', '!', '?', '\n', '\t', '1', '🚀']
    for (let trial = 0; trial < 500; trial += 1) {
      const length = Math.floor(rnd() * 80)
      let raw = ''
      for (let index = 0; index < length; index += 1) {
        raw += alphabet[Math.floor(rnd() * alphabet.length)]
      }
      const once = cleanGeneratedTitle(raw)
      const twice = cleanGeneratedTitle(once)
      assert.equal(twice, once)
      assert.ok(once.length <= 40)
      assert.equal(once, once.trim())
      assert.equal(/\s{2,}/.test(once), false)
      if (once.length > 0) {
        assert.equal(/^["'「『《【\s]/.test(once), false)
        assert.equal(/["'」』》】。.!?？\s]$/.test(once), false)
      }
    }
  })
})

describe('property: SSE decoder is independent of network chunking', () => {
  it('produces identical events for whole, split-at-every-position, and char-by-char delivery', () => {
    const decoder = (chunks: string[]) => {
      const instance = new ServerSentEventDecoder()
      const events = []
      for (const chunk of chunks) {
        events.push(...instance.push(chunk))
      }
      events.push(...instance.end())
      return events
    }
    const samples = [
      'data: a\n\ndata: b\n\n',
      'event: x\ndata: line1\ndata: line2\n\n',
      'data: a\r\ndata: b\r\n\r\n',
      'data: a\rdata: b\r\r',
      ': comment\ndata: hi\n\n',
      'data: no-blank-end',
      'data: trail\r',
      'id: 1\ndata:x\n\ndata: y\n\n',
      'data: 中文\n\n',
      'event: ping\ndata: {}\n\n: keepalive\n\n',
    ]
    for (const sample of samples) {
      const whole = decoder([sample])
      for (let split = 0; split <= sample.length; split += 1) {
        assert.deepEqual(decoder([sample.slice(0, split), sample.slice(split)]), whole, sample)
      }
      assert.deepEqual(decoder([...sample]), whole, sample)
    }
  })
})

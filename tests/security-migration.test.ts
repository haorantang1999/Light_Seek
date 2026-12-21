import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  FIXED_API_KEY_MASK,
  LEGACY_API_KEYS_STORAGE_KEY,
  LEGACY_SINGLE_API_KEY_STORAGE_KEY,
  migrateLegacyApiKeys,
  type KeyValueStorageLike,
  type KeyringBackend,
} from '../src/services/keyring.js'

const createMemoryStorage = (initial: Record<string, string> = {}): KeyValueStorageLike & { dump: () => Record<string, string> } => {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
    dump: () => Object.fromEntries(map.entries()),
  }
}

const createMemoryKeyring = (options: {
  failOnProvider?: string
  corruptReadOnProvider?: string
} = {}): KeyringBackend & { secrets: Map<string, string> } => {
  const secrets = new Map<string, string>()
  return {
    secrets,
    setProviderKey: async (providerId, key) => {
      if (options.failOnProvider === providerId) {
        throw new Error(`Windows Credential Manager error on ${providerId}`)
      }
      secrets.set(providerId, key)
    },
    deleteProviderKey: async (providerId) => {
      secrets.delete(providerId)
    },
    getProviderKey: async (providerId) => {
      if (options.corruptReadOnProvider === providerId) {
        return 'corrupted-value'
      }
      return secrets.get(providerId) ?? null
    },
    getProviderKeyStatuses: async (providerIds) =>
      Object.fromEntries(providerIds.map((id) => [id, secrets.has(id)])),
  }
}

describe('Security: legacy localStorage API Key migration to system keyring', () => {
  it('migrates all legacy plaintext keys to keyring, verifies them, and clears localStorage on full success', async () => {
    const storage = createMemoryStorage({
      [LEGACY_API_KEYS_STORAGE_KEY]: JSON.stringify({
        deepseek: 'sk-deepseek-real-secret-123',
        minimax: 'sk-minimax-real-secret-456',
      }),
      [LEGACY_SINGLE_API_KEY_STORAGE_KEY]: 'sk-older-single-key',
    })
    const keyring = createMemoryKeyring()

    const result = await migrateLegacyApiKeys(keyring, storage)
    assert.equal(result.migratedCount, 2)
    assert.equal(result.clearedLegacy, true)
    assert.deepEqual(result.failedProviders, [])
    assert.equal(result.error, undefined)

    assert.equal(keyring.secrets.get('deepseek'), 'sk-deepseek-real-secret-123')
    assert.equal(keyring.secrets.get('minimax'), 'sk-minimax-real-secret-456')
    assert.equal(storage.getItem(LEGACY_API_KEYS_STORAGE_KEY), null, 'plaintext api-keys must be cleared')
    assert.equal(
      storage.getItem(LEGACY_SINGLE_API_KEY_STORAGE_KEY),
      null,
      'legacy single api-key must be cleared'
    )
  })

  it('never deletes original localStorage plaintext keys when keyring write fails and reports actionable error', async () => {
    const originalPayload = JSON.stringify({
      deepseek: 'sk-ds-keep-safe',
      minimax: 'sk-mm-keep-safe',
    })
    const storage = createMemoryStorage({
      [LEGACY_API_KEYS_STORAGE_KEY]: originalPayload,
    })
    const keyring = createMemoryKeyring({ failOnProvider: 'minimax' })

    const result = await migrateLegacyApiKeys(keyring, storage)
    assert.equal(result.migratedCount, 1)
    assert.equal(result.clearedLegacy, false)
    assert.deepEqual(result.failedProviders, ['minimax'])
    assert.ok(result.error?.includes('Windows Credential Manager error on minimax'))
    assert.equal(
      storage.getItem(LEGACY_API_KEYS_STORAGE_KEY),
      originalPayload,
      'must preserve original localStorage config when migration fails'
    )
  })

  it('never deletes original localStorage plaintext keys when readback verification mismatches', async () => {
    const originalPayload = JSON.stringify({ deepseek: 'sk-ds-verify-test' })
    const storage = createMemoryStorage({ [LEGACY_API_KEYS_STORAGE_KEY]: originalPayload })
    const keyring = createMemoryKeyring({ corruptReadOnProvider: 'deepseek' })

    const result = await migrateLegacyApiKeys(keyring, storage)
    assert.equal(result.clearedLegacy, false)
    assert.deepEqual(result.failedProviders, ['deepseek'])
    assert.ok(result.error?.includes('verification mismatch'))
    assert.equal(storage.getItem(LEGACY_API_KEYS_STORAGE_KEY), originalPayload)
  })

  it('uses a constant-length mask independent of real API Key length', () => {
    assert.equal(FIXED_API_KEY_MASK, '••••••••••••')
    assert.equal(FIXED_API_KEY_MASK.length, 12)
  })
})

describe('Security: Tauri 2 CSP & HTTP capability allowlist audit', () => {
  it('enforces non-null strict CSP and dragDropEnabled: false in tauri.conf.json', () => {
    const confPath = resolve(process.cwd(), 'src-tauri/tauri.conf.json')
    const conf = JSON.parse(readFileSync(confPath, 'utf-8')) as {
      version: string
      app: {
        windows: Array<{ label?: string; dragDropEnabled?: boolean }>
        security?: { csp?: string | null }
      }
    }

    assert.equal(conf.version, '0.2.0')
    assert.equal(conf.app.windows[0]?.dragDropEnabled, false)
    const csp = conf.app.security?.csp
    assert.equal(typeof csp, 'string', 'CSP must not be null')
    assert.ok(csp && csp.includes("default-src 'self'"))
    assert.ok(csp && csp.includes("script-src 'self'"))
    const scriptDirective = csp
      ?.split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith('script-src'))
    assert.ok(scriptDirective)
    assert.equal(scriptDirective?.includes('unsafe-inline'), false)
    assert.equal(scriptDirective?.includes('unsafe-eval'), false)
  })

  it('restricts tauri-plugin-http capabilities to explicit official provider domains without wildcards', () => {
    const capPath = resolve(process.cwd(), 'src-tauri/capabilities/default.json')
    const cap = JSON.parse(readFileSync(capPath, 'utf-8')) as {
      windows: string[]
      permissions: Array<
        | string
        | {
            identifier: string
            allow?: Array<{ url: string }>
          }
      >
    }

    assert.ok(cap.windows.includes('main'))
    assert.ok(cap.windows.includes('quick-ask'))

    const httpPerm = cap.permissions.find(
      (p): p is { identifier: string; allow?: Array<{ url: string }> } =>
        typeof p === 'object' && p !== null && p.identifier === 'http:default'
    )
    assert.ok(httpPerm && Array.isArray(httpPerm.allow))
    const urls = httpPerm.allow.map((entry) => entry.url)
    for (const url of urls) {
      assert.equal(url === 'https://*' || url === 'http://*' || url === '*', false, `wildcard forbidden: ${url}`)
      assert.ok(url.startsWith('https://'), `must use HTTPS allowlist entry: ${url}`)
    }
    for (const host of [
      'api.deepseek.com',
      'api.minimax.cn',
      'api.moonshot.cn',
      'dashscope.aliyuncs.com',
      'open.bigmodel.cn',
      'opencode.ai',
    ]) {
      assert.ok(urls.some((u) => u.includes(host)), `missing official provider domain ${host}`)
    }
  })
})

/**
 * Tauri 2 桌面桥接层：统一封装 IPC invoke 与事件订阅。
 * 浏览器开发模式或 Node 测试环境下安全降级为无操作。
 */

type TauriInternals = {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>
  transformCallback: (callback: (payload: unknown) => void, once?: boolean) => number
}

type TauriEventInternals = {
  unregisterListener: (event: string, eventId: number) => void
}

const getInternals = (): TauriInternals | null => {
  if (typeof window === 'undefined') {
    return null
  }
  const candidate = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals })
    .__TAURI_INTERNALS__
  return candidate && typeof candidate.invoke === 'function' ? candidate : null
}

export const isTauriDesktop = (): boolean => getInternals() !== null

export const invokeTauri = async <T = unknown>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T> => {
  const internals = getInternals()
  if (!internals) {
    throw new Error(`Tauri desktop runtime is unavailable (command: ${cmd})`)
  }
  return internals.invoke<T>(cmd, args)
}

export const listenTauriEvent = async <T = unknown>(
  event: string,
  handler: (payload: T) => void
): Promise<() => void> => {
  const internals = getInternals()
  if (!internals || typeof internals.transformCallback !== 'function') {
    return () => {}
  }
  const callbackId = internals.transformCallback((raw) => {
    const record = raw as { payload?: T } | null
    handler((record && 'payload' in record ? record.payload : raw) as T)
  })
  const eventId = await internals.invoke<number>('plugin:event|listen', {
    event,
    target: { kind: 'Any' },
    handler: callbackId,
  })
  return () => {
    const evtInternals = (
      window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__?: TauriEventInternals }
    ).__TAURI_EVENT_PLUGIN_INTERNALS__
    evtInternals?.unregisterListener(event, eventId)
    void internals.invoke('plugin:event|unlisten', { event, eventId }).catch(() => {})
  }
}

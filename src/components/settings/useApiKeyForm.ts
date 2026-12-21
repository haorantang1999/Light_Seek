import { useState } from 'react'
import { ApiError, syncDynamicModels, verifyApiKey } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import { saveProviderApiKey } from '../../services/keyring.js'
import { useSettings } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'

/** 输入 API Key 后先通过当前厂商适配器校验，通过才保存；动态模型厂商保存后顺带拉取可用模型 */
export const useApiKeyForm = (onSaved?: () => void) => {
  const t = useTranslate()
  const [value, setValue] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null)
  const cause = failure?.cause
  const error =
    failure === null
      ? null
      : classifyApiError(cause) === 'unauthorized'
        ? t('apiKeyInvalid')
        : classifyApiError(cause) === 'network'
          ? t('commonNetworkErrorToast')
          : t('apiKeyVerificationFailed', {
              message:
                cause instanceof ApiError && cause.localMessage
                  ? t(cause.localMessage.key, cause.localMessage.params)
                  : cause instanceof Error
                    ? cause.message
                    : String(cause),
            })

  const clearError = () => setFailure(null)

  const submit = async () => {
    const apiKey = value.trim()
    if (!apiKey || verifying) {
      return
    }
    const targetProviderId = useSettings.getState().providerId
    setVerifying(true)
    setFailure(null)
    try {
      await verifyApiKey(apiKey, undefined, targetProviderId)
      if (useSettings.getState().providerId !== targetProviderId) {
        return
      }
      await saveProviderApiKey(targetProviderId, apiKey)
      setValue('')
      onSaved?.()
      void syncDynamicModels(targetProviderId, apiKey, true)
    } catch (e) {
      if (useSettings.getState().providerId === targetProviderId) {
        setFailure({ cause: e })
      }
    } finally {
      setVerifying(false)
    }
  }

  return { value, setValue, verifying, error, submit, clearError }
}

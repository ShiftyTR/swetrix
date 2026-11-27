import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import Alert from '~/ui/Alert'
import Button from '~/ui/Button'
import Input from '~/ui/Input'
import Loader from '~/ui/Loader'
import { Text } from '~/ui/Text'

type Source = 'panel' | 'env' | 'default'

interface AISettingsData {
  canManage: boolean
  baseUrl?: string
  model?: string
  titleModel?: string
  hasApiKey?: boolean
  apiKeyPreview?: string | null
  sources?: {
    baseUrl: Source
    apiKey: Source
    model: Source
    titleModel: Source
  }
}

const request = async <T,>(body?: Record<string, unknown>): Promise<T> => {
  const response = await fetch('/api/ai-settings', {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  })
  const result = await response.json()
  if (!response.ok || result?.error) {
    throw new Error(
      Array.isArray(result?.error)
        ? result.error.join(', ')
        : result?.error || result?.message || 'Request failed',
    )
  }
  return result
}

const AISettings = () => {
  const { t } = useTranslation('common')
  const [data, setData] = useState<AISettingsData | null>(null)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{
    ok: boolean
    error?: string
  } | null>(null)

  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [titleModel, setTitleModel] = useState('')
  const [apiKey, setApiKey] = useState('')

  const applyData = useCallback((next: AISettingsData) => {
    setData(next)
    setBaseUrl(next.sources?.baseUrl === 'panel' ? (next.baseUrl ?? '') : '')
    setModel(next.sources?.model === 'panel' ? (next.model ?? '') : '')
    setTitleModel(
      next.sources?.titleModel === 'panel' ? (next.titleModel ?? '') : '',
    )
    setApiKey('')
  }, [])

  useEffect(() => {
    request<AISettingsData>()
      .then(applyData)
      .catch((error: Error) => setLoadError(error.message))
  }, [applyData])

  const save = async (extra: Record<string, unknown> = {}) => {
    setSaving(true)
    setTestResult(null)
    try {
      const input: Record<string, unknown> = {
        baseUrl,
        model,
        titleModel,
        ...extra,
      }
      if (apiKey.trim()) input.apiKey = apiKey.trim()

      applyData(await request<AISettingsData>({ operation: 'save', input }))
      toast.success(t('aiSettings.saved'))
    } catch (error) {
      toast.error(
        (error as Error).message || t('apiNotifications.somethingWentWrong'),
      )
    } finally {
      setSaving(false)
    }
  }

  const runTest = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      setTestResult(
        await request<{ ok: boolean; error?: string }>({ operation: 'test' }),
      )
    } catch (error) {
      setTestResult({ ok: false, error: (error as Error).message })
    } finally {
      setTesting(false)
    }
  }

  if (loadError) {
    return (
      <Alert variant='error' title={t('aiSettings.loadFailed')}>
        {loadError}
      </Alert>
    )
  }

  if (!data) {
    return (
      <div className='flex justify-center py-12'>
        <Loader />
      </div>
    )
  }

  if (!data.canManage) {
    return (
      <Alert variant='info' title={t('aiSettings.ownerOnlyTitle')}>
        {t('aiSettings.ownerOnly')}
      </Alert>
    )
  }

  const fallbackHint = (
    field: keyof NonNullable<AISettingsData['sources']>,
  ) => {
    const source = data.sources?.[field]
    if (source === 'env') return t('aiSettings.fromEnv')
    if (source === 'default') return t('aiSettings.fromDefault')
    return t('aiSettings.fromPanel')
  }

  return (
    <div className='max-w-xl space-y-6'>
      <Text as='p' size='sm' colour='secondary'>
        {t('aiSettings.description')}
      </Text>

      <Input
        label={t('aiSettings.baseUrl')}
        type='url'
        value={baseUrl}
        placeholder={data.baseUrl}
        onChange={(event) => setBaseUrl(event.target.value)}
        hint={`${t('aiSettings.baseUrlHint')} ${fallbackHint('baseUrl')}`}
      />

      <div>
        <Input
          label={t('aiSettings.apiKey')}
          type='password'
          value={apiKey}
          autoComplete='new-password'
          placeholder={
            data.hasApiKey
              ? `${data.apiKeyPreview ?? ''} (${t('aiSettings.keySet')})`
              : t('aiSettings.keyPlaceholder')
          }
          onChange={(event) => setApiKey(event.target.value)}
          hint={`${t('aiSettings.apiKeyHint')} ${fallbackHint('apiKey')}`}
        />
        {data.hasApiKey && data.sources?.apiKey === 'panel' ? (
          <Button
            variant='secondary'
            size='sm'
            className='mt-2'
            disabled={saving}
            onClick={() => void save({ clearApiKey: true })}
          >
            {t('aiSettings.removeKey')}
          </Button>
        ) : null}
      </div>

      <Input
        label={t('aiSettings.model')}
        value={model}
        placeholder={data.model}
        onChange={(event) => setModel(event.target.value)}
        hint={`${t('aiSettings.modelHint')} ${fallbackHint('model')}`}
      />

      <Input
        label={t('aiSettings.titleModel')}
        value={titleModel}
        placeholder={data.titleModel || data.model}
        onChange={(event) => setTitleModel(event.target.value)}
        hint={`${t('aiSettings.titleModelHint')} ${fallbackHint('titleModel')}`}
      />

      {testResult ? (
        <Alert
          variant={testResult.ok ? 'success' : 'error'}
          title={
            testResult.ok ? t('aiSettings.testOk') : t('aiSettings.testFailed')
          }
        >
          {testResult.ok ? t('aiSettings.testOkDesc') : testResult.error}
        </Alert>
      ) : null}

      <div className='flex flex-wrap gap-3'>
        <Button loading={saving} disabled={testing} onClick={() => void save()}>
          {t('common.save')}
        </Button>
        <Button
          variant='secondary'
          loading={testing}
          disabled={saving || !data.hasApiKey}
          onClick={() => void runTest()}
        >
          {t('aiSettings.testConnection')}
        </Button>
      </div>
    </div>
  )
}

export default AISettings

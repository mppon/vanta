import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ExchangeMeta } from './types'
import { getAggregatedResponse, getExchange, getPayload, listExchanges } from './api'
import { JsonPayloadViewer } from './components/JsonPayloadViewer'
import { parsePayload, type ParsedPayload } from './payload'

type DetailTab = 'meta' | 'request' | 'response' | 'aggregate'

function formatBytes(value: number | undefined): string {
  const bytes = Number(value ?? 0)
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatTime(value: string | undefined): string {
  if (!value) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).format(new Date(value))
}

function formatDuration(value: number | undefined): string {
  if (value === undefined) return '—'
  if (value < 1000) return `${value} ms`
  return `${(value / 1000).toFixed(2)} s`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface CallListProps {
  calls: ExchangeMeta[]
  selectedId?: string
  onSelect: (id: string) => void
}

function CallList({ calls, selectedId, onSelect }: CallListProps) {
  if (calls.length === 0) return <div className="list-message">暂无调用记录</div>

  return calls.map(call => (
    <button
      className={`call-item${call?.id === selectedId ? ' selected' : ''}`}
      key={call?.id}
      type="button"
      onClick={() => onSelect(call?.id)}
    >
      <span className="call-top">
        <span className={`status-dot ${call?.status ?? ''}`} />
        <span className="call-model">{call?.model ?? call?.requestPath ?? 'unknown request'}</span>
        <span className="provider">{call?.provider ?? 'unknown'}</span>
      </span>
      <span className="call-bottom">
        <span>{call?.id?.slice(0, 8) ?? ''}</span>
        <span>{formatDuration(call?.durationMs)}</span>
        <span>{formatTime(call?.startedAt)}</span>
      </span>
    </button>
  ))
}

interface MetricProps {
  label: string
  value: string
}

function Metric({ label, value }: MetricProps) {
  return (
    <div className="metric">
      <span className="metric-label">{label}</span>
      <span className="metric-value">{value}</span>
    </div>
  )
}

interface CallDetailsProps {
  call: ExchangeMeta
  activeTab: DetailTab
  loading: boolean
  payload?: ParsedPayload
  payloadError?: string
  onTabChange: (tab: DetailTab) => void
}

function CallDetails({ call, activeTab, loading, payload, payloadError, onTabChange }: CallDetailsProps) {
  const rawUrl = activeTab === 'request' || activeTab === 'response'
    ? `/api/exchanges/${encodeURIComponent(call?.id ?? '')}/${activeTab}`
    : undefined

  return (
    <section className="details">
      <header className="details-header">
        <div>
          <div className="eyebrow">{call?.provider ?? 'unknown'} · {call?.method ?? ''}</div>
          <h2>{call?.model ?? call?.id ?? 'LLM call'}</h2>
        </div>
        <div className="details-actions">
          <span className="status-label">{call?.status ?? 'unknown'} · HTTP {call?.upstreamStatus ?? '—'}</span>
          {rawUrl && <a className="raw-link" href={rawUrl} target="_blank" rel="noreferrer">打开原始文件</a>}
        </div>
      </header>

      <div className="metrics">
        <Metric label="Duration" value={formatDuration(call?.durationMs)} />
        <Metric label="First token" value={formatDuration(call?.ttftMs)} />
        <Metric label="Request" value={formatBytes(call?.request?.bytes)} />
        <Metric label="Response" value={formatBytes(call?.response?.bytes)} />
      </div>

      <nav className="tabs" aria-label="调用详情">
        {(['meta', 'request', 'response', 'aggregate'] as DetailTab[]).map(tab => (
          <button
            className={activeTab === tab ? 'active' : ''}
            key={tab}
            type="button"
            onClick={() => onTabChange(tab)}
          >
            {{ meta: '元信息', request: '完整请求', response: '完整响应', aggregate: '整合响应' }[tab]}
          </button>
        ))}
      </nav>

      <div className="payload-frame">
        {loading && <div className="payload-loading">正在读取…</div>}
        {payloadError && <div className="payload-error">读取失败：{payloadError}</div>}
        {!loading && !payloadError && payload && <JsonPayloadViewer payload={payload} />}
      </div>
    </section>
  )
}

export default function App() {
  const [calls, setCalls] = useState<ExchangeMeta[]>([])
  const [selectedId, setSelectedId] = useState<string>()
  const [selectedCall, setSelectedCall] = useState<ExchangeMeta>()
  const [activeTab, setActiveTab] = useState<DetailTab>('meta')
  const [payload, setPayload] = useState<ParsedPayload>()
  const [payloadError, setPayloadError] = useState<string>()
  const [payloadLoading, setPayloadLoading] = useState(false)
  const [online, setOnline] = useState(false)
  const [search, setSearch] = useState('')
  const [provider, setProvider] = useState('all')

  const refreshCalls = useCallback(async (signal?: AbortSignal) => {
    try {
      setCalls(await listExchanges(signal))
      setOnline(true)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      setOnline(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void refreshCalls(controller.signal)
    const timer = window.setInterval(() => void refreshCalls(), 3000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [refreshCalls])

  useEffect(() => {
    if (!selectedId) return
    const controller = new AbortController()
    void getExchange(selectedId, controller.signal)
      .then(setSelectedCall)
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === 'AbortError')) setPayloadError(errorMessage(error))
      })
    return () => controller.abort()
  }, [selectedId])

  useEffect(() => {
    if (!selectedId) return
    const updatedCall = calls?.find(call => call?.id === selectedId)
    if (!updatedCall) return
    setSelectedCall(current => {
      if (current?.status === updatedCall?.status && current?.completedAt === updatedCall?.completedAt) return current
      return updatedCall
    })
  }, [calls, selectedId])

  useEffect(() => {
    if (!selectedCall) return
    if (activeTab === 'meta') {
      setPayload({ kind: 'json', format: 'json', data: selectedCall })
      setPayloadError(undefined)
      setPayloadLoading(false)
      return
    }

    const controller = new AbortController()
    setPayload(undefined)
    setPayloadError(undefined)
    setPayloadLoading(true)
    const payloadPromise = activeTab === 'aggregate'
      ? getAggregatedResponse(selectedCall?.id, controller.signal)
        .then(data => ({ kind: 'json', format: 'json', data }) as ParsedPayload)
      : getPayload(selectedCall?.id, activeTab, controller.signal)
        .then(parsePayload)
    void payloadPromise
      .then(setPayload)
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === 'AbortError')) setPayloadError(errorMessage(error))
      })
      .finally(() => {
        if (!controller.signal.aborted) setPayloadLoading(false)
      })
    return () => controller.abort()
  }, [activeTab, selectedCall])

  const filteredCalls = useMemo(() => {
    const query = search.trim().toLowerCase()
    return calls?.filter((call) => {
      const providerMatches = provider === 'all' || call?.provider === provider
      const searchable = `${call?.id ?? ''} ${call?.callId ?? ''} ${call?.model ?? ''}`.toLowerCase()
      return providerMatches && (!query || searchable.includes(query))
    }) ?? []
  }, [calls, provider, search])

  const selectCall = (id: string) => {
    setSelectedId(id)
    setSelectedCall(calls?.find(call => call?.id === id))
    setActiveTab('meta')
    setPayloadError(undefined)
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <header className="brand">
          <div className="brand-mark">V</div>
          <div>
            <h1>Vanta Trace</h1>
            <p>LLM request inspector</p>
          </div>
          <span className={`connection${online ? ' online' : ''}`} title={online ? '已连接' : '连接断开'} />
        </header>

        <div className="filters">
          <input
            type="search"
            placeholder="搜索模型或请求 ID"
            value={search}
            onChange={event => setSearch(event?.target?.value ?? '')}
          />
          <select aria-label="Provider" value={provider} onChange={event => setProvider(event?.target?.value ?? 'all')}>
            <option value="all">全部 Provider</option>
            <option value="openai">OpenAI</option>
            <option value="anthropic">Anthropic</option>
          </select>
        </div>

        <div className="list-heading">
          <span>最近调用</span>
          <button type="button" onClick={() => void refreshCalls()}>刷新</button>
        </div>
        <div className="calls-list">
          <CallList calls={filteredCalls} selectedId={selectedId} onSelect={selectCall} />
        </div>
      </aside>

      <main className="content">
        {!selectedCall && (
          <section className="empty-state">
            <div className="empty-glyph">{'{ }'}</div>
            <h2>选择一次 LLM 调用</h2>
            <p>查看 SDK 发出的完整请求和代理收到的原始响应。</p>
          </section>
        )}
        {selectedCall && (
          <CallDetails
            call={selectedCall}
            activeTab={activeTab}
            loading={payloadLoading}
            payload={payload}
            payloadError={payloadError}
            onTabChange={setActiveTab}
          />
        )}
      </main>
    </div>
  )
}

import { useCallback, useEffect, useMemo, useState } from 'react'
import { JsonView } from 'react-json-view-lite'
import type { ParsedPayload } from '../payload'

const jsonStyles = {
  container: 'json-tree',
  basicChildStyle: 'json-child',
  childFieldsContainer: 'json-children',
  label: 'json-label',
  clickableLabel: 'json-label json-clickable',
  nullValue: 'json-null',
  undefinedValue: 'json-null',
  stringValue: 'json-string',
  booleanValue: 'json-boolean',
  numberValue: 'json-number',
  otherValue: 'json-other',
  punctuation: 'json-punctuation',
  collapseIcon: 'json-toggle json-collapse',
  expandIcon: 'json-toggle json-expand',
  collapsedContent: 'json-collapsed',
  noQuotesForStringValues: false,
  quotesForFieldNames: true,
  stringifyStringValues: true,
  ariaLables: {
    collapseJson: '折叠 JSON',
    expandJson: '展开 JSON'
  }
}

interface JsonPayloadViewerProps {
  payload: ParsedPayload
}

export function JsonPayloadViewer({ payload }: JsonPayloadViewerProps) {
  const [expandDepth, setExpandDepth] = useState(2)

  useEffect(() => setExpandDepth(2), [payload])

  const shouldExpandNode = useCallback((level: number) => {
    return expandDepth === Number.POSITIVE_INFINITY || level < expandDepth
  }, [expandDepth])

  const summary = useMemo(() => {
    if (payload?.format !== 'sse') return 'JSON'
    return `SSE · ${payload?.eventCount ?? 0} events`
  }, [payload])

  if (payload?.kind === 'text') {
    return <pre className="raw-payload">{payload?.data}</pre>
  }

  return (
    <div className="json-viewer">
      <div className="json-toolbar">
        <span>{summary}</span>
        <div className="json-actions">
          <button type="button" onClick={() => setExpandDepth(Number.POSITIVE_INFINITY)}>全部展开</button>
          <button type="button" onClick={() => setExpandDepth(2)}>展开两层</button>
          <button type="button" onClick={() => setExpandDepth(1)}>收起节点</button>
        </div>
      </div>
      <div className="json-scroll">
        <JsonView
          data={payload?.data}
          style={jsonStyles}
          shouldExpandNode={shouldExpandNode}
          clickToExpandNode
        />
      </div>
    </div>
  )
}

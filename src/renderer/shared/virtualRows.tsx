import React, { useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

interface Props<T> {
  items: T[]
  height: number
  rowKey: (item: T, index: number) => string | number
  children: (item: T, index: number) => React.ReactNode
  viewport?: React.RefObject<HTMLDivElement | null>
}

export function VirtualRows<T>({ items, height, rowKey, children, viewport }: Props<T>) {
  const host = useRef<HTMLDivElement>(null)
  const large = items.length > 60
  const list = useVirtualizer({
    enabled: large,
    count: items.length,
    estimateSize: () => height,
    overscan: 6,
    getItemKey: index => rowKey(items[index], index),
    getScrollElement: () => viewport?.current ?? host.current,
    scrollMargin: viewport ? 30 : 0
  })
  if (!large) return <>{items.map((item, i) => <React.Fragment key={rowKey(item, i)}>{children(item, i)}</React.Fragment>)}</>
  return <div ref={host} className={viewport ? undefined : 'virtual-scroll'}>
    <div style={{ height: list.getTotalSize(), position: 'relative' }}>
      {list.getVirtualItems().map(row => <div key={row.key} ref={list.measureElement} data-index={row.index}
        style={{ position: 'absolute', insetInline: 0, top: 0, display: 'flow-root', transform: 'translateY(' + (row.start - list.options.scrollMargin) + 'px)' }}>
        {children(items[row.index], row.index)}
      </div>)}
    </div>
  </div>
}

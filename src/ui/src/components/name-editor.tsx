import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { endRename, send, startRename, useHost } from '@/bridge/host'
import type { Id } from '@/bridge/protocol'

export function NameEditor(props: { id: Id; label: string; place: string; className?: string }) {
  const { id, label, place } = props
  const renaming = useHost((s) => s.renaming)
  const editing = renaming?.id === id && (renaming.place === place || (renaming.place === null && place !== 'inspector'))

  if (editing) return <NameInput key={renaming.seq} id={id} label={label} className={props.className} />
  return (
    <span
      className={cn('min-w-0 truncate', props.className)}
      onDoubleClick={(e) => {
        e.stopPropagation()
        startRename(id, place)
      }}
    >
      {label}
    </span>
  )
}

function NameInput(props: { id: Id; label: string; className?: string }) {
  const { id, label } = props
  const [text, setText] = useState(label)
  const input = useRef<HTMLInputElement>(null)
  const done = useRef(false)

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.select()
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  const finish = (commit: boolean) => {
    if (done.current) return
    done.current = true
    const name = text.trim()
    if (commit && name !== label.trim()) send({ type: 'rename', id, name })
    endRename()
  }

  return (
    <input
      ref={input}
      aria-label="Name"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish(true)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') finish(true)
        else if (e.key === 'Escape') finish(false)
      }}
      className={cn('min-w-0 rounded-sm border border-ring bg-background px-1 outline-none', props.className)}
    />
  )
}

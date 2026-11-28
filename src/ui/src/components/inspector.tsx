import { Trash2, Ungroup } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { BrandIcon, NodeIcon } from '@/components/brand-icon'
import { BlendHint } from '@/components/blend-hint'
import { ParamSlider } from '@/components/param-slider'
import { ColorField } from '@/components/color-field'
import { CodeView } from '@/components/code-view'
import { NameEditor } from '@/components/name-editor'
import { send, useHost } from '@/bridge/host'
import type { Id, OperationKind, SceneNode } from '@/bridge/protocol'
import { OPERATIONS, displayParams, isDeform, typeLabel } from '@/lib/scene'

/** Bottom half of the panel; what it shows depends on the selection (pick order). */
export function Inspector(props: {
  selected: SceneNode[]
  labels: Map<string, string>
  roots: Set<string>
  onEditCode?: (id: Id) => void
}) {
  const { labels, roots } = props
  const doc = useHost((s) => s.doc)
  const selected = props.selected.filter((n) => !n.missing)
  if (selected.length === 0) return null
  const one = selected[0]
  if (selected.length === 1)
    return (
      <>
        {one.kind === 'primitive' ? (
          <PrimitiveSection key={one.id} node={one} labels={labels} onEditCode={props.onEditCode} />
        ) : one.op === 'blend' ? (
          <BlendSection key={one.id} node={one} labels={labels} />
        ) : one.op === 'offset' ? (
          <OffsetSection key={one.id} node={one} labels={labels} />
        ) : isDeform(one.op) ? (
          <DeformSection key={one.id} node={one} labels={labels} />
        ) : (
          <CombineSection key={`${doc}/${one.id}`} operands={one.children ?? []} labels={labels} existing={one} />
        )}
      </>
    )
  const canCombine = selected.length >= 2 && selected.every((n) => roots.has(n.id))
  if (canCombine) return <CombineSection key={selected.map((s) => s.id).join()} operands={selected} labels={labels} />
  return (
    <Section title="Combine">
      <p className="type-small text-muted-foreground">
        Select two or more top-level nodes.
      </p>
    </Section>
  )
}

function Section(props: { title: string; badge?: string; children: React.ReactNode; icon?: React.ReactNode; nameId?: Id }) {
  return (
    <section className="grid gap-3 px-4 py-4">
      <header className="flex min-w-0 items-center gap-2">
        {props.icon}
        <h2 className="type-heading flex min-w-0">
          {props.nameId ? <NameEditor id={props.nameId} label={props.title} place="inspector" className="w-full" /> : <span className="truncate">{props.title}</span>}
        </h2>
        {props.badge && <Badge variant="secondary" className="ml-auto">{props.badge}</Badge>}
      </header>
      {props.children}
    </section>
  )
}

// ── One primitive: its SDF parameters ──

export function PrimitiveSection(props: {
  node: SceneNode
  labels: Map<string, string>
  hideCode?: boolean
  onEditCode?: (id: Id) => void
}) {
  const { node } = props
  const units = useHost((s) => s.settings.units)
  const notice = useHost((s) => s.notice)
  const params = displayParams(node)
  const fn = node.userFn
  // FFunction: SDF.L and SDF.u.<name> go through setParam too.
  const fnValues = fn ? [{ key: 'L', value: fn.lipschitz }, ...fn.params.map((p) => ({ key: `u.${p.name}`, value: p.value }))] : []
  const values = [...params, ...fnValues]
  // Slider range is fixed per object (the section is keyed by id) so it doesn't move while dragging.
  const [max] = useState(() => Math.max(1, ...params.map((p) => p.value * 3)))
  const [maxL] = useState(() => Math.max(4, 2 * (fn?.lipschitz ?? 1)))
  // Host echoes are ignored until they catch up, so a stale scene snapshot can't yank the slider.
  const [drag, setDrag] = useState<{ key: string; value: number } | null>(null)
  const [pending, setPending] = useState<{ key: string; value: number } | null>(null)
  const live = useRef({ timer: 0, key: '', value: 0, previewed: false })
  const hostValue = values.find((p) => p.key === pending?.key)?.value
  const caughtUp = pending == null || (hostValue !== undefined && Math.abs(hostValue - pending.value) < 1e-6)
  if (!drag && pending && caughtUp) setPending(null)
  const [seenNotice, setSeenNotice] = useState(notice?.id)
  if (notice && notice.id !== seenNotice) {
    setSeenNotice(notice.id)
    // A rejected value (zero size, and so on) never lands; show the host's value again.
    if (notice.level === 'warning' && !drag) setPending(null)
  }

  const sendParam = (key: string, value: number, preview: boolean) => {
    setPending({ key, value })
    send({ type: 'setParam', id: node.id, name: key, value, preview })
  }
  const preview = (key: string, value: number) => {
    const l = live.current
    l.key = key
    l.value = value
    setDrag({ key, value })
    if (l.timer) return
    l.timer = window.setTimeout(() => {
      l.timer = 0
      l.previewed = true
      sendParam(l.key, l.value, true)
    }, l.previewed ? PREVIEW_MS : 0)
  }
  const commit = (key: string, value: number) => {
    const l = live.current
    clearTimeout(l.timer)
    l.timer = 0
    setDrag(null)
    const current = values.find((p) => p.key === key)?.value
    if (l.previewed || current === undefined || Math.abs(current - value) >= 1e-6) sendParam(key, value, false)
    l.previewed = false
  }
  // Unmounted mid-drag (selection changed): close the gesture.
  useEffect(() => {
    const l = live.current
    return () => {
      clearTimeout(l.timer)
      if (l.previewed || l.timer) send({ type: 'setParam', id: node.id, name: l.key, value: l.value })
    }
  }, [node.id])

  const shown = (key: string, value: number) =>
    drag?.key === key ? drag.value : pending?.key === key ? pending.value : value

  // SDF.Color: throttled previews while the picker is open; the final value is one undo step.
  const liveColor = useRef({ timer: 0, color: '', previewed: false })
  const previewColor = (color: string) => {
    const l = liveColor.current
    l.color = color
    if (l.timer) return
    l.timer = window.setTimeout(() => {
      l.timer = 0
      l.previewed = true
      send({ type: 'setColor', id: node.id, color: l.color, preview: true })
    }, PREVIEW_MS)
  }
  const commitColor = (color: string) => {
    const l = liveColor.current
    clearTimeout(l.timer)
    Object.assign(l, { timer: 0, previewed: false })
    send({ type: 'setColor', id: node.id, color })
  }
  useEffect(() => {
    const l = liveColor.current
    return () => {
      clearTimeout(l.timer)
      if (l.previewed) send({ type: 'setColor', id: node.id, color: l.color })
    }
  }, [node.id])

  return (
    <Section title={props.labels.get(node.id) ?? ''} nameId={node.id} badge={typeLabel(node)} icon={<NodeIcon node={node} className="size-6" />}>
      <ColorField label="Color" value={node.color ?? '#FCFCFC'} onChange={previewColor} onCommit={commitColor} />
      {fn && (
        <>
          {!props.hideCode && (
            <CodeView fn={fn} onEdit={props.onEditCode ? () => props.onEditCode!(node.id) : undefined} />
          )}
          {fn.params.map((p) => {
            const r = userParamRange(p.default)
            return (
              <ParamSlider
                key={p.name}
                label={p.name}
                value={shown(`u.${p.name}`, p.value)}
                min={r.min}
                max={r.max}
                step={r.step}
                belowMin
                onChange={(v) => preview(`u.${p.name}`, v)}
                onCommit={(v) => commit(`u.${p.name}`, v)}
              />
            )
          })}
          <ParamSlider
            label="Lipschitz L"
            value={shown('L', fn.lipschitz)}
            min={0.01}
            max={maxL}
            onChange={(v) => preview('L', v)}
            onCommit={(v) => commit('L', v)}
          />
          {params.length > 0 && <SubHeading>Bounding box</SubHeading>}
        </>
      )}
      {params.length === 0 && !node.custom && !fn && <p className="text-muted-foreground">No parameters.</p>}
      {params.map((p) => (
        <ParamSlider
          key={p.key}
          label={p.label}
          units={units}
          value={shown(p.key, p.value)}
          min={0}
          max={max}
          onChange={(v) => preview(p.key, v)}
          onCommit={(v) => commit(p.key, v)}
        />
      ))}
      <Button variant="outline" onClick={() => send({ type: 'deleteNodes', ids: [node.id] })}>
        <Trash2 /> Delete
      </Button>
    </Section>
  )
}

// ── ≥ 2 objects / nodes: new operation; or one operation node: edit it ──

/** Unwrap removes the node and leaves its children in its place. Delete removes the node and everything under it. */
function NodeActions(props: { id: Id }) {
  return (
    <div className="flex gap-2">
      <Button variant="outline" className="flex-1" onClick={() => send({ type: 'deleteNodes', ids: [props.id] })}>
        <Ungroup /> Unwrap
      </Button>
      <Button variant="outline" className="flex-1" onClick={() => send({ type: 'deleteNodes', ids: [props.id], deep: true })}>
        <Trash2 /> Delete
      </Button>
    </div>
  )
}

function CombineSection(props: { operands: SceneNode[]; labels: Map<string, string>; existing?: SceneNode }) {
  const { labels, existing } = props
  const units = useHost((s) => s.settings.units)
  const [op, setOp] = useState<OperationKind>('union')
  const [k, setK] = useState(existing?.k ?? 5)

  // Host values win when they change (undo, another edit); unrelated scene updates keep local edits.
  // Not mid-drag, and not until the host has caught up with our last edit (stale echoes would yank the slider back).
  const [dragging, setDragging] = useState(false)
  const [pending, setPending] = useState<{ k: number } | null>(null)
  const [synced, setSynced] = useState({ k: existing?.k })
  const caughtUp = !pending || existing?.k === pending.k
  if (existing && !dragging && caughtUp && (pending || existing.k !== synced.k)) {
    setPending(null)
    setSynced({ k: existing.k })
    if (existing.k !== undefined) setK(existing.k)
  }

  // Live edits of an existing group's blend. Previews are throttled; release sends the final value (= one undo step).
  const live = useRef({ timer: 0, k: 0, sent: null as { op: 'group'; k: number } | null, previewed: false })
  const edit = (next: { k: number }, preview: boolean) => {
    if (!existing) return
    live.current.sent = { op: 'group', ...next }
    setPending(next)
    send({ type: 'setOperation', id: existing.id, op: 'group', ...next, preview })
  }
  const previewK = (v: number) => {
    const l = live.current
    l.k = v
    if (l.timer) return
    l.timer = window.setTimeout(() => {
      l.timer = 0
      if (l.k === (l.previewed ? l.sent?.k : existing?.k)) return
      l.previewed = true
      edit({ k: l.k }, true)
    }, PREVIEW_MS)
  }
  const commitK = (v: number) => {
    const l = live.current
    clearTimeout(l.timer)
    l.timer = 0
    setK(v)
    setDragging(false)
    // Final message closes the host's gesture, so send it even if the drag ended where it started.
    if (l.previewed || v !== existing?.k) edit({ k: v }, false)
    l.previewed = false
  }
  // Unmounted mid-drag (selection changed): close the gesture.
  const id = existing?.id
  useEffect(() => {
    const l = live.current
    return () => {
      clearTimeout(l.timer)
      if (id && l.previewed && l.sent) send({ type: 'setOperation', id, ...l.sent, k: l.k })
    }
  }, [id])

  const operands = props.operands
  const preset = existing ? presetOf(existing) : op
  const doc = useHost((s) => s.doc)
  const maxKey = existing ? `${doc}/${existing.id}` : ''
  const [max, setMaxState] = useState(() => (existing && blendMax.get(maxKey)) || 20)
  const setMax = (v: number) => {
    setMaxState(v)
    if (existing) blendMax.set(maxKey, v)
  }

  return (
    <Section
      title={existing ? (labels.get(existing.id) ?? 'Group') : 'Combine'}
      nameId={existing?.id}
      badge={existing ? 'Group' : `${operands.length} operands`}
      icon={existing ? <NodeIcon node={existing} className="size-6" /> : <BrandIcon name={OPERATIONS[op].icon} className="size-6" />}
    >

      <ToggleGroup
        type="single"
        variant="outline"
        spacing={0}
        value={preset ?? ''}
        onValueChange={(v) => {
          if (!v) return
          if (!existing) return setOp(v as OperationKind)
          if (v !== preset) send({ type: 'setOperation', id: existing.id, op: v as OperationKind, k })
        }}
        className="w-full"
      >
        {(Object.keys(OPERATIONS) as OperationKind[]).map((kind) => (
          <ToggleGroupItem key={kind} value={kind} className="flex-1 px-1" aria-label={OPERATIONS[kind].label}>
            <BrandIcon name={OPERATIONS[kind].icon} /> {OPERATIONS[kind].label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <ParamSlider
        label="Blend radius"
        wrapInput={(input) => <BlendHint op="group" units={units}>{input}</BlendHint>}
        units={k === 0 ? 'sharp' : units}
        value={k}
        max={max}
        onMaxChange={setMax}
        onChange={(v) => {
          setK(v)
          if (!existing) return
          setDragging(true)
          previewK(v)
        }}
        onCommit={(v) => {
          if (v > max) setMax(v)
          return existing ? commitK(v) : setK(v)
        }}
      />

      {existing ? (
        <NodeActions id={existing.id} />
      ) : (
        <Button onClick={() => send({ type: 'applyOperation', operands: operands.map((o) => o.id), op, k })}>
          Apply {OPERATIONS[op].label.toLowerCase()}
        </Button>
      )}
    </Section>
  )
}

// ── One deform node: its params ──

function DeformSection(props: { node: SceneNode; labels: Map<string, string> }) {
  const { node, labels } = props
  const units = useHost((s) => s.settings.units)
  const params = displayParams(node)
  const isAngle = node.op !== 'repeat'
  const [max] = useState(() => (isAngle ? 360 : Math.max(1, ...params.map((p) => p.value * 3))))

  // Throttled previews while dragging; release sends the final value (= one undo step).
  const live = useRef({ timer: 0, name: '', value: 0, previewed: false })
  const preview = (name: string, value: number) => {
    const l = live.current
    Object.assign(l, { name, value })
    if (l.timer) return
    l.timer = window.setTimeout(() => {
      l.timer = 0
      l.previewed = true
      send({ type: 'setNodeParam', id: node.id, name: l.name, value: l.value, preview: true })
    }, PREVIEW_MS)
  }
  const commit = (name: string, value: number) => {
    const l = live.current
    clearTimeout(l.timer)
    Object.assign(l, { timer: 0, previewed: false })
    send({ type: 'setNodeParam', id: node.id, name, value })
  }
  useEffect(() => {
    const l = live.current
    return () => {
      clearTimeout(l.timer)
      if (l.previewed) send({ type: 'setNodeParam', id: node.id, name: l.name, value: l.value })
    }
  }, [node.id])

  return (
    <Section title={labels.get(node.id) ?? ''} nameId={node.id} badge={typeLabel(node)} icon={<NodeIcon node={node} className="size-6" />}>
      {node.refMissing && (
        <p className="type-small text-muted-foreground">{node.op === 'repeat' ? 'Box' : 'Axis line'} deleted; drawn unwarped.</p>
      )}
      {params.map((p) => (
        <ParamSlider
          key={p.key}
          label={p.label}
          units={isAngle ? '°' : units}
          value={p.value}
          min={isAngle ? -max : 0}
          max={max}
          step={isAngle ? 1 : 0.01}
          onChange={(v) => preview(p.key, v)}
          onCommit={(v) => commit(p.key, v)}
        />
      ))}
      {node.op === 'repeat' && (
        <Button variant="outline" onClick={() => send({ type: 'blendRepeat', id: node.id })}>
          <BrandIcon name="blend" /> Blend the copies
        </Button>
      )}
      <NodeActions id={node.id} />
    </Section>
  )
}

/** Blend node above a Repeat. The slider is the same one a union uses; it fillets every copy. */
function BlendSection(props: { node: SceneNode; labels: Map<string, string> }) {
  const { node, labels } = props
  return (
    <Section title={labels.get(node.id) ?? ''} nameId={node.id} badge="Blend" icon={<BrandIcon name="blend" className="size-6" />}>
      <BlendSlider id={node.id} k={node.k ?? 0} />
      <NodeActions id={node.id} />
    </Section>
  )
}

function BlendSlider(props: { id: Id; k: number }) {
  const units = useHost((s) => s.settings.units)
  const [k, setK] = useState(props.k)
  const [dragging, setDragging] = useState(false)
  const [pending, setPending] = useState<number | null>(null)
  if (!dragging && pending === null && k !== props.k) setK(props.k)
  if (!dragging && pending !== null && Math.abs((props.k ?? 0) - pending) < 1e-6) setPending(null)

  const live = useRef({ timer: 0, k: props.k, previewed: false })
  const sendK = (value: number, preview: boolean) => {
    setPending(value)
    send({ type: 'setOperation', id: props.id, op: 'blend', k: value, preview })
  }
  const preview = (value: number) => {
    const l = live.current
    l.k = value
    if (l.timer) return
    l.timer = window.setTimeout(() => {
      l.timer = 0
      l.previewed = true
      sendK(l.k, true)
    }, PREVIEW_MS)
  }
  const commit = (value: number) => {
    const l = live.current
    clearTimeout(l.timer)
    l.timer = 0
    setDragging(false)
    if (l.previewed || value !== props.k) sendK(value, false)
    l.previewed = false
  }
  useEffect(() => {
    const l = live.current
    return () => {
      clearTimeout(l.timer)
      if (l.previewed) send({ type: 'setOperation', id: props.id, op: 'blend', k: l.k })
    }
  }, [props.id])

  return (
    <ParamSlider
      label="Blend radius"
      wrapInput={(input) => <BlendHint op="blend" units={units}>{input}</BlendHint>}
      units={k === 0 ? 'sharp' : units}
      value={k}
      max={20}
      onChange={(v) => {
        setK(v)
        setDragging(true)
        preview(v)
      }}
      onCommit={(v) => {
        setK(v)
        commit(v)
      }}
    />
  )
}

/** Offset node above a union, intersection, or difference. Positive distance grows the solid. */
function OffsetSection(props: { node: SceneNode; labels: Map<string, string> }) {
  const { node, labels } = props
  return (
    <Section title={labels.get(node.id) ?? ''} nameId={node.id} badge="Offset" icon={<BrandIcon name="offset" className="size-6" />}>
      <OffsetSlider id={node.id} k={node.k ?? 0} />
      <NodeActions id={node.id} />
    </Section>
  )
}

function OffsetSlider(props: { id: Id; k: number }) {
  const units = useHost((s) => s.settings.units)
  const [k, setK] = useState(props.k)
  const [dragging, setDragging] = useState(false)
  const [pending, setPending] = useState<number | null>(null)
  if (!dragging && pending === null && k !== props.k) setK(props.k)
  if (!dragging && pending !== null && Math.abs((props.k ?? 0) - pending) < 1e-6) setPending(null)

  const live = useRef({ timer: 0, k: props.k, previewed: false })
  const sendK = (value: number, preview: boolean) => {
    setPending(value)
    send({ type: 'setOperation', id: props.id, op: 'offset', k: value, preview })
  }
  const preview = (value: number) => {
    const l = live.current
    l.k = value
    if (l.timer) return
    l.timer = window.setTimeout(() => {
      l.timer = 0
      l.previewed = true
      sendK(l.k, true)
    }, PREVIEW_MS)
  }
  const commit = (value: number) => {
    const l = live.current
    clearTimeout(l.timer)
    l.timer = 0
    setDragging(false)
    if (l.previewed || value !== props.k) sendK(value, false)
    l.previewed = false
  }
  useEffect(() => {
    const l = live.current
    return () => {
      clearTimeout(l.timer)
      if (l.previewed) send({ type: 'setOperation', id: props.id, op: 'offset', k: l.k })
    }
  }, [props.id])

  return (
    <ParamSlider
      label="Offset"
      units={units}
      value={k}
      min={-20}
      max={20}
      belowMin
      onChange={(v) => {
        setK(v)
        setDragging(true)
        preview(v)
      }}
      onCommit={(v) => {
        setK(v)
        commit(v)
      }}
    />
  )
}

/** Runs FTwist / FBend / FRepeat on the selection (they then ask for the line / box).
 *  A Repeat also gets Blend. A union, intersection, or difference also gets Offset. */
const blendMax = new Map<string, number>()

function presetOf(group: SceneNode): OperationKind | undefined {
  const modes = (group.children ?? []).map((_, i) => group.modes?.[i] ?? 'add')
  if (modes[0] !== 'add') return undefined
  const rest = modes.slice(1)
  if (rest.every((m) => m === 'add')) return 'union'
  if (rest.every((m) => m === 'subtract')) return 'subtract'
  if (rest.every((m) => m === 'intersect')) return 'intersect'
  return undefined
}

/** Icon + label button that runs a Rhino command (Create / Deform grids). */

function SubHeading(props: { children: React.ReactNode }) {
  return <h3 className="type-label -mb-1 text-muted-foreground">{props.children}</h3>
}

/**
 * FFunction param slider range from its declared default d (no units / sign info in the code):
 * d > 0 → [0, 4d], d < 0 → [4d, 0], d = 0 → [-1, 1]. Step ≈ span / 100, a power of ten.
 * Typed values may go past either end (the slider then stretches to include them).
 */
function userParamRange(d: number): { min: number; max: number; step: number } {
  const [min, max] = d > 0 ? [0, 4 * d] : d < 0 ? [4 * d, 0] : [-1, 1]
  const step = 10 ** Math.floor(Math.log10((max - min) / 100))
  return { min, max, step }
}

/** Live blend previews: at most one per this many ms (~30 Hz); the final value always follows on release. */
const PREVIEW_MS = 33


import { Check, ChevronRight, Copy, Crown, Eye, EyeOff, FolderPlus, Grid3x3, Lock, Pencil, Trash2, Ungroup } from 'lucide-react'
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { cn } from '@/lib/utils'
import { BrandIcon, NodeIcon } from '@/components/brand-icon'
import { BlendHint } from '@/components/blend-hint'
import { Input } from '@/components/ui/input'
import { NameEditor } from '@/components/name-editor'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { send, startRename, useHost } from '@/bridge/host'
import { BASE_TIP, IDLE_TIPS, MODES, ROOT_TIP, rowIdle, rowMode } from '@/lib/scene'
import type { Id, RowMode, SceneNode, SelectMode } from '@/bridge/protocol'

type ModeRow = { parent: Id; child: Id }
type ModeMenu = { x: number; y: number; rows: ModeRow[]; current: RowMode; key: string }
type RowMenu = { x: number; y: number; id: Id; path: string; operation: boolean; group: boolean; parent: Id | null; canBase: boolean }

function modeRows(scene: SceneNode[], selection: Set<Id>, clicked: ModeRow): ModeRow[] {
  if (!selection.has(clicked.child)) return [clicked]
  const rows = new Map<string, ModeRow>()
  const walk = (nodes: SceneNode[]) =>
    nodes.forEach((n) => {
      n.children?.forEach((c, i) => {
        if (n.op === 'group' && (i > 0 || n.modes?.[i] !== 'add') && selection.has(c.id)) rows.set(`${n.id}/${c.id}`, { parent: n.id, child: c.id })
      })
      if (n.children) walk(n.children)
    })
  walk(scene)
  rows.set(`${clicked.parent}/${clicked.child}`, clicked)
  return [...rows.values()]
}

/**
 * Browser tree (Fusion 360 browser / CATIA spec tree). Primitives are leaves; operation nodes
 * nest their operands. Click selects, Ctrl/Cmd+click toggles, Shift+click adds.
 * Shared operands (DAG) show under each parent and expand/collapse together.
 */
export function SceneTree(props: {
  nodes: SceneNode[]
  labels: Map<string, string>
  selection: Set<Id>
  onSelect: (ids: Id[], mode: SelectMode) => void
  onSetVisible: (id: Id, visible: boolean) => void
}) {
  // Collapsed rather than expanded, so new operation nodes start open.
  const [collapsed, setCollapsed] = useState<Set<Id>>(new Set())
  const toggle = (id: Id) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const [drag, setDragState] = useState<Drag | null>(null)
  const [drop, setDropState] = useState<Drop | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const dropRef = useRef<Drop | null>(null)
  const pending = useRef<{ drag: Drag; x: number; y: number } | null>(null)
  const targets = useRef(new Map<string, Target>())
  const clickBlocked = useRef(false)
  const [register] = useState(() => (path: string, target: Target | null) => {
    if (target) targets.current.set(path, target)
    else targets.current.delete(path)
  })
  const setDrop = (d: Drop | null) => {
    if (dropRef.current?.path === d?.path && dropRef.current?.zone === d?.zone) return
    dropRef.current = d
    setDropState(d)
  }
  const endDrag = () => {
    pending.current = null
    dragRef.current = null
    setDragState(null)
    setDrop(null)
  }
  const hit = (x: number, y: number, d: Drag): Drop | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop-path]')
    if (!el) return null
    const path = el.dataset.dropPath ?? ''
    if (path === '') return d.from && !d.stuck ? { path: '', zone: 'root' } : null
    const target = targets.current.get(path)
    const r = el.getBoundingClientRect()
    const zone = target?.zone((y - r.top) / r.height, d) ?? null
    return zone ? { path, zone } : null
  }
  useEffect(() => {
    const move = (e: globalThis.PointerEvent) => {
      const p = pending.current
      if (!p) return
      if (!dragRef.current) {
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 4) return
        dragRef.current = p.drag
        setDragState(p.drag)
      }
      setDrop(hit(e.clientX, e.clientY, dragRef.current))
    }
    const up = (e: globalThis.PointerEvent) => {
      const d = dragRef.current
      if (d) {
        const at = hit(e.clientX, e.clientY, d)
        if (at?.zone === 'root') send({ type: 'moveNode', id: d.id, from: d.from, to: null })
        else if (at) targets.current.get(at.path)?.drop(at.zone, d)
        clickBlocked.current = true
        setTimeout(() => (clickBlocked.current = false), 0)
      }
      endDrag()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && pending.current) endDrag()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', endDrag)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', endDrag)
      window.removeEventListener('keydown', key)
    }
  }, [])
  const dnd: Dnd = {
    drag,
    drop,
    begin: (e, d) => {
      pending.current = { drag: d, x: e.clientX, y: e.clientY }
    },
    register,
    clickBlocked: () => clickBlocked.current,
  }

  const [menu, setMenu] = useState<RowMenu | null>(null)
  const [modeMenu, setModeMenu] = useState<ModeMenu | null>(null)
  useEffect(() => {
    if (!menu && !modeMenu) return
    const close = () => {
      setMenu(null)
      setModeMenu(null)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
    }
  }, [menu, modeMenu])
  const openModeMenu = (at: DOMRect, row: ModeRow, current: RowMode, key: string) => {
    setMenu(null)
    setModeMenu(modeMenu?.key === key ? null : { x: at.left, y: at.bottom + 4, rows: modeRows(props.nodes, props.selection, row), current, key })
  }

  if (props.nodes.length === 0)
    return <p className="type-small px-4 py-6 text-center text-muted-foreground">No F-rep objects yet. Create one from the Freppuccino toolbar.</p>

  return (
    <>
      <ul role="tree" aria-multiselectable className="py-1">
        {props.nodes.map((node, i) => (
          <TreeRow
            key={node.id}
            node={node}
            depth={0}
            {...props}
            path={node.id}
            parent={null}
            index={i}
            dnd={dnd}
            collapsed={collapsed}
            onToggle={toggle}
            onDeleteMenu={setMenu}
            modeMenuKey={modeMenu?.key ?? null}
            onModeMenu={openModeMenu}
          />
        ))}
      </ul>
      {modeMenu && (
        <div
          role="menu"
          className="fixed z-50 w-40 rounded-md border border-input bg-popover p-1 text-popover-foreground shadow-float"
          style={{ left: modeMenu.x, top: modeMenu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {(Object.keys(MODES) as RowMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              role="menuitemradio"
              aria-checked={mode === modeMenu.current}
              className={cn('type-small flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left hover:bg-accent', mode === modeMenu.current && 'bg-accent/60')}
              onClick={() => {
                send({ type: 'setModes', rows: modeMenu.rows.map((r) => ({ ...r, mode })) })
                setModeMenu(null)
              }}
            >
              <BrandIcon name={MODES[mode].icon} className="size-[17px]" />
              <span className="flex-1">{MODES[mode].label}</span>
              {mode === modeMenu.current && <Check className="size-3.5" />}
            </button>
          ))}
        </div>
      )}
      {drag?.from && !drag.stuck && (
        <div
          data-drop-path=""
          className={cn(
            'type-small sticky bottom-0 mx-2 mb-2 grid h-9 place-items-center rounded-sm border border-dashed bg-background text-muted-foreground',
            drop?.zone === 'root' && 'border-primary bg-accent/50 text-foreground',
          )}
        >
          Move to top level
        </div>
      )}
      {menu && (
        <div
          role="menu"
          className="fixed z-50 min-w-36 rounded-md border border-input bg-popover p-1 text-popover-foreground shadow-float"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="type-small flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
            onClick={() => {
              startRename(menu.id, menu.path)
              setMenu(null)
            }}
          >
            <Pencil className="size-3.5" /> Rename
          </button>
          <button
            type="button"
            role="menuitem"
            className="type-small flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
            onClick={() => {
              send({ type: 'duplicate', id: menu.id, ...(menu.parent ? { parent: menu.parent } : {}) })
              setMenu(null)
            }}
          >
            <Copy className="size-3.5" /> Duplicate
          </button>
          {menu.group && (
            <button
              type="button"
              role="menuitem"
              className="type-small flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
              onClick={() => {
                send({ type: 'newGroup', parent: menu.id })
                setMenu(null)
              }}
            >
              <FolderPlus className="size-3.5" /> Add Nested Group
            </button>
          )}
          {menu.parent === null && (
            <button
              type="button"
              role="menuitem"
              className="type-small flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
              onClick={() => {
                send({ type: 'meshRoot', id: menu.id })
                setMenu(null)
              }}
            >
              <Grid3x3 className="size-3.5" /> Mesh
            </button>
          )}
          {menu.canBase && menu.parent && (
            <button
              type="button"
              role="menuitem"
              className="type-small flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
              onClick={() => {
                send({ type: 'makeBase', parent: menu.parent!, child: menu.id })
                setMenu(null)
              }}
            >
              <Crown className="size-3.5" /> Make Base Object
            </button>
          )}
          {menu.operation && (
            <button
              type="button"
              role="menuitem"
              className="type-small flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
              onClick={() => {
                send({ type: 'deleteNodes', ids: [menu.id] })
                setMenu(null)
              }}
            >
              <Ungroup className="size-3.5" /> Unwrap
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="type-small flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent"
            onClick={() => {
              send({ type: 'deleteNodes', ids: [menu.id], deep: menu.operation })
              setMenu(null)
            }}
          >
            <Trash2 className="size-3.5" /> Delete
          </button>
        </div>
      )}
    </>
  )
}

type Drag = { id: Id; from: Id | null; index: number; inside: Set<Id>; stuck: boolean }
type Drop = { path: string; zone: 'before' | 'after' | 'into' | 'root' }
type Target = { zone: (y: number, drag: Drag) => Drop['zone'] | null; drop: (zone: Drop['zone'], drag: Drag) => void }
type Dnd = {
  drag: Drag | null
  drop: Drop | null
  begin: (e: PointerEvent, drag: Drag) => void
  register: (path: string, target: Target | null) => void
  clickBlocked: () => boolean
}

const isCombine = (n: SceneNode | null) => !n || n.op === 'group'
const placeable = (target: SceneNode | null) => target?.placement !== 'mixed'

function subtreeIds(node: SceneNode, into = new Set<Id>()): Set<Id> {
  into.add(node.id)
  node.children?.forEach((c) => subtreeIds(c, into))
  return into
}

function TreeRow(props: {
  node: SceneNode
  depth: number
  path: string
  parent: SceneNode | null
  index: number
  dnd: Dnd
  labels: Map<string, string>
  selection: Set<Id>
  collapsed: Set<Id>
  onToggle: (id: Id) => void
  onSelect: (ids: Id[], mode: SelectMode) => void
  onSetVisible: (id: Id, visible: boolean) => void
  onDeleteMenu: (menu: RowMenu) => void
  modeMenuKey: string | null
  onModeMenu: (at: DOMRect, row: ModeRow, current: RowMode, key: string) => void
}) {
  const { node, depth, selection, collapsed, parent, index, dnd } = props
  const hasChildren = !!node.children?.length
  const open = hasChildren && !collapsed.has(node.id)
  const selected = selection.has(node.id)

  const canDelete = !node.missing
  const renamingHere = useHost((s) => s.renaming?.id === node.id && (s.renaming.place === null || s.renaming.place === props.path))

  const onClick = (e: MouseEvent) => {
    if (dnd.clickBlocked()) return
    const mode: SelectMode = e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'add' : 'replace'
    props.onSelect([node.id], mode)
  }

  const zoneAt = (y: number, drag: Drag): Drop['zone'] | null => {
    if (drag.stuck) return null
    const canInto = node.kind === 'operation' && isCombine(node) && !node.missing && !drag.inside.has(node.id) &&
      drag.from !== node.id && placeable(node)
    const canBeside = isCombine(parent) && !(parent && drag.inside.has(parent.id)) && node.id !== drag.id && placeable(parent)
    if (canInto && (!canBeside || (y > 0.25 && y < 0.75))) return 'into'
    if (!canBeside) return null
    return y < 0.5 ? 'before' : 'after'
  }

  const onDrop = (zone: Drop['zone'], drag: Drag) => {
    if (zone === 'into') {
      if (drag.from !== node.id) send({ type: 'moveNode', id: drag.id, from: drag.from, to: node.id })
      return
    }
    const to = parent?.id ?? null
    if (to === null) {
      if (drag.from !== null) send({ type: 'moveNode', id: drag.id, from: drag.from, to: null })
      return
    }
    let at = zone === 'before' ? index : index + 1
    if (drag.from === to && drag.index < at) at--
    if (drag.from === to && drag.index === at) return
    send({ type: 'moveNode', id: drag.id, from: drag.from, to, index: at })
  }

  const dropZone = dnd.drop?.path === props.path ? dnd.drop.zone : null
  useEffect(() => {
    dnd.register(props.path, { zone: zoneAt, drop: onDrop })
  })
  const { register } = dnd
  useEffect(() => () => register(props.path, null), [register, props.path])

  const expandTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelExpand = () => {
    if (expandTimer.current) clearTimeout(expandTimer.current)
    expandTimer.current = null
  }
  useEffect(() => {
    if (dropZone !== 'into' || !hasChildren || !collapsed.has(node.id)) return cancelExpand()
    if (!expandTimer.current) expandTimer.current = setTimeout(() => {
      expandTimer.current = null
      props.onToggle(node.id)
    }, 600)
  })
  useEffect(() => cancelExpand, [])

  return (
    <li role="treeitem" aria-selected={selected} aria-expanded={hasChildren ? open : undefined}>
      <div
        data-drop-path={props.path}
        onPointerDown={(e) => {
          if (e.button !== 0 || node.missing || renamingHere || (e.target as HTMLElement).closest('input, button')) return
          dnd.begin(e, { id: node.id, from: parent?.id ?? null, index, inside: subtreeIds(node), stuck: !isCombine(parent) || parent?.placement === 'mixed' })
        }}
        onClick={onClick}
        onContextMenu={(e) => {
          if (!canDelete || (e.target as HTMLElement).closest('input')) return
          e.preventDefault()
          props.onSelect([node.id], 'replace')
          props.onDeleteMenu({
            x: e.clientX,
            y: e.clientY,
            id: node.id,
            path: props.path,
            operation: node.kind === 'operation',
            group: node.op === 'group',
            parent: parent?.id ?? null,
            canBase: parent?.op === 'group' && (index > 0 || rowMode(parent, index) !== 'add'),
          })
        }}
        className={cn(
          'group relative mx-2 flex h-7 cursor-default items-center gap-1.5 rounded-sm pr-1 select-none hover:bg-accent/50',
          selected && 'bg-accent font-bold hover:bg-accent',
          (!node.visible || (parent?.op === 'group' && rowIdle(parent, index))) && 'text-muted-foreground [&_[data-slot=brand-icon]]:opacity-40',
          node.missing && 'italic line-through',
          dnd.drag?.id === node.id && 'opacity-50',
          dropZone === 'into' && 'bg-accent/50 ring-2 ring-primary ring-inset',
        )}
        style={{ paddingLeft: 4 + depth * 16 }}
      >
        {(dropZone === 'before' || dropZone === 'after') && (
          <span
            aria-hidden
            className={cn('pointer-events-none absolute right-0 h-0.5 rounded-full bg-primary', dropZone === 'before' ? '-top-px' : '-bottom-px')}
            style={{ left: 4 + depth * 16 }}
          />
        )}
        <button
          type="button"
          aria-label={open ? 'Collapse' : 'Expand'}
          tabIndex={-1}
          onClick={(e) => (e.stopPropagation(), props.onToggle(node.id))}
          className={cn('grid size-4 place-items-center rounded-sm text-muted-foreground hover:bg-foreground/10', !hasChildren && 'invisible')}
        >
          <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
        </button>
        <ModeCell {...props} />
        <NodeIcon node={node} className="size-5" />
        <NameEditor
          id={node.id}
          place={props.path}
          label={props.labels.get(node.id) ?? ''}
          className={cn('flex-1', node.kind === 'operation' && 'font-extrabold')}
        />
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {(node.op === 'group' || node.op === 'blend') && !node.missing && (
            <BlendField id={node.id} op={node.op} k={node.k ?? 0} />
          )}
          {node.locked && <Lock className="size-3.5 text-muted-foreground" />}
          {!node.missing && <button
            type="button"
            aria-label={node.visible ? 'Hide' : 'Show'}
            onClick={(e) => (e.stopPropagation(), props.onSetVisible(node.id, !node.visible))}
            className={cn(
              'grid size-6 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring',
              node.visible && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
            )}
          >
            {node.visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
          </button>}
        </span>
      </div>
      {open && (
        <ul role="group">
          {node.children!.map((child, i) => (
            <TreeRow
              key={`${i}:${child.id}`}
              {...props}
              node={child}
              depth={depth + 1}
              path={`${props.path}/${i}:${child.id}`}
              parent={node}
              index={i}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

function ModeCell(props: {
  node: SceneNode
  parent: SceneNode | null
  index: number
  path: string
  modeMenuKey: string | null
  onModeMenu: (at: DOMRect, row: ModeRow, current: RowMode, key: string) => void
}) {
  const { node, parent, index } = props
  if (!parent)
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span aria-label="Top level" className="grid size-[22px] shrink-0 place-items-center">
            <span className="size-1.5 rounded-full border-[1.5px] border-muted-foreground opacity-60" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-56">{ROOT_TIP}</TooltipContent>
      </Tooltip>
    )
  if (parent.op !== 'group') return <span aria-hidden className="w-[22px] shrink-0" />
  const mode = rowMode(parent, index)
  if (index === 0 && mode === 'add')
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span aria-label="Base" className="grid size-[22px] shrink-0 place-items-center">
            <span className="size-1.5 rounded-full bg-muted-foreground opacity-60" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-56">{BASE_TIP}</TooltipContent>
      </Tooltip>
    )
  const idle = rowIdle(parent, index)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={MODES[mode].label}
          aria-haspopup="menu"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            props.onModeMenu(e.currentTarget.getBoundingClientRect(), { parent: parent.id, child: node.id }, mode, props.path)
          }}
          className={cn(
            'grid size-[22px] shrink-0 place-items-center rounded-sm border border-input bg-card outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
            props.modeMenuKey === props.path && 'border-ink',
          )}
        >
          <BrandIcon name={MODES[mode].icon} className="size-[17px]" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{(idle && IDLE_TIPS[mode]) || MODES[mode].tip}</TooltipContent>
    </Tooltip>
  )
}

/** Typed blend for an operation node. Commits on Enter or blur, same path as the inspector slider. */
function BlendField(props: { id: Id; op: 'group' | 'blend'; k: number }) {
  const { id, op, k } = props
  const units = useHost((s) => s.settings.units)
  const [text, setText] = useState(() => formatBlend(k))
  const [shown, setShown] = useState(k)
  if (k !== shown) {
    setShown(k)
    setText(formatBlend(k))
  }

  const commit = () => {
    const raw = text.trim()
    const v = Number(raw)
    if (raw === '' || !Number.isFinite(v) || v < 0 || v === k) {
      setText(formatBlend(k))
      return
    }
    setText(formatBlend(v))
    send({ type: 'setOperation', id, op, k: v })
  }

  return (
    <BlendHint op={op} units={units}>
      <Input
        inputMode="decimal"
        aria-label="Blend radius"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        className="type-numeric h-5 w-14 px-1 text-right font-medium"
      />
    </BlendHint>
  )
}

const formatBlend = (v: number) => String(Math.round(v * 1000) / 1000)

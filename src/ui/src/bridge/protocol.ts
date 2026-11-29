// Messages between this page and Rhino.
// Mirror of src/Freppuccino/Ui/UiProtocol.cs — change both together. Docs: docs/side-panel.md.

/** Primitive: Rhino object id (GUID). Operation: CSG node name, e.g. "N3". */
export type Id = string

export type OperationKind = 'union' | 'subtract' | 'intersect'
export type RowMode = 'add' | 'subtract' | 'intersect'
/** Domain warps of one child (children[0]), shaped by a Rhino line (twist, bend) or box (repeat). */
export type DeformKind = 'twist' | 'bend' | 'repeat'

/**
 * One row in the browser tree. Primitives (Rhino objects with SDF.* user text) are leaves;
 * operations (CSG nodes) nest their operands as children. A group's children[0] is its base; every later child
 * combines with the rows above it by its mode (modes[i]).
 * The CSG graph is a DAG: a shared operand appears under each parent.
 */
export interface SceneNode {
  id: Id
  kind: 'primitive' | 'operation'
  name?: string
  visible: boolean
  locked: boolean
  /** primitive: IQ function name, e.g. "sdSphere", "sdBox" */
  sdfType?: string
  /** primitive: SDF.<param> values without the prefix, e.g. { s: 1 } or { "b.x": 1, "b.y": 2, "b.z": 3 } */
  params?: Record<string, number>
  /** operation. 'blend' sits above a repeat; 'offset' sits above a group. */
  op?: 'group' | DeformKind | 'blend' | 'offset'
  /** operation: blend distance in model units, 0 = sharp. On a blend node, fillets every copy. On an offset node, the signed surface shift (positive grows). */
  k?: number
  children?: SceneNode[]
  /** operand whose object / node was deleted */
  missing?: boolean
  /** deform: Rhino id of its axis line / box (deform params are in `params`: twist angle; bend angle, direction; repeat x, y, z) */
  ref?: Id
  /** deform: ref deleted or no longer a line / box (child drawn unwarped) */
  refMissing?: boolean
  /** primitive: SDF.Color "#RRGGBB" used by the viewport shader (white if the object has none) */
  color?: string
  /** primitive: a gumball scale or shear the parameters cannot express (SDF.Linear.*). Sliders are hidden. */
  custom?: boolean
  /** primitive sdUser (FFunction) only. Its `params` then holds just the box half-extents b.x/b.y/b.z. */
  userFn?: UserFnInfo
  placement?: string
  modes?: RowMode[]
}

/** FFunction: SDF.Code compiled by the host (UserFn/UserFnCompiler). */
export interface UserFnInfo {
  code: string
  ok: boolean
  /** program hash, when ok */
  hash?: string
  /** 1-based line / column */
  diagnostics: { line: number; column: number; message: string }[]
  /** declared params in order; value = SDF.u.<name> or the default. Empty when the code doesn't compile. */
  params: { name: string; value: number; default: number }[]
  /** SDF.L (field = f / L); 1 when missing or invalid */
  lipschitz: number
  /** non-code reason it isn't drawn (invalid SDF.L) */
  error?: string
}

export type ShapeDisplay = 'Silhouette' | 'Wireframe' | 'Hidden'
export type GeometryDisplay = 'Ghosted' | 'Shaded' | 'Wireframe' | 'Arctic' | 'Rendered'
export type HiddenLineDisplay = 'Faint' | 'Off'

export interface DisplaySettings {
  cutters: ShapeDisplay
  otherShapes: ShapeDisplay
  geometry: GeometryDisplay
  hiddenLines: HiddenLineDisplay
}

export interface UiSettings {
  units: string
  display: DisplaySettings
}

export type PanelTab = 'scene' | 'script' | 'ai' | 'settings'


export type Theme = 'light' | 'dark'

// ── Host → UI ──
export type HostMessage =
  | { type: 'state'; scene: SceneNode[]; selection: Id[]; settings: UiSettings; theme: Theme; frepMode: boolean; doc: string }
  | { type: 'scene'; scene: SceneNode[] }
  | { type: 'view'; frepMode: boolean }
  | { type: 'settings'; settings: UiSettings }
  | { type: 'showTab'; tab: PanelTab }
  /** selected primitives (Rhino selection) + operation nodes (kept by the host) */
  | { type: 'selection'; ids: Id[] }
  | { type: 'notice'; level: 'info' | 'warning' | 'error'; text: string }
  | { type: 'compiling'; active: boolean }
  | { type: 'beginRename'; id: Id }
  /** Reply to an aiTool request (same callId). error is meant for the model. */
  | { type: 'aiToolResult'; callId: string; ok: boolean; result?: unknown; error?: string }

// ── UI → Host ──
export type SelectMode = 'replace' | 'add' | 'toggle'
/** Must match UiController.AllowedCommands */
export type AllowedCommand =
  | 'FBox' | 'FSphere' | 'FCylinder' | 'FCone' | 'FPyramid' | 'FEllipsoid' | 'FTorus' | 'FFunction'
  | 'FTwist' | 'FBend' | 'FRepeat'
  | 'Freppuccino'

export type UiMessage =
  | { type: 'ready' }
  /** While an F-CSG command waits for operands, the host feeds clicked nodes to it instead of selecting. */
  | { type: 'select'; ids: Id[]; mode: SelectMode }
  /** primitive: Rhino show/hide; operation: hides the node's result (undoable) */
  | { type: 'setVisible'; id: Id; visible: boolean }
  | { type: 'runCommand'; command: AllowedCommand }
  | { type: 'showFrepMode' }
  /** preview: live drag tick, no undo; the next non-preview setParam ends the gesture as one undo step.
   *  sdUser also takes name "L" (> 0) and "u.<param>" (declared param, any finite value). */
  | { type: 'setParam'; id: Id; name: string; value: number; preview?: boolean }
  /** Writes SDF.Color ("#RRGGBB") on a primitive; preview as setOperation (one undo step per gesture). */
  | { type: 'setColor'; id: Id; color: string; preview?: boolean }
  /** New group over ≥ 2 top-level primitives / nodes with a preset: union = all add, subtract = operands[0] minus the rest, intersect = all intersect. */
  | { type: 'applyOperation'; operands: Id[]; op: OperationKind; k: number }
  /** Insert a blend node (k = 0) directly above a repeat. */
  | { type: 'blendRepeat'; id: Id }
  /** Insert an offset node (k = 0) directly above a group. */
  | { type: 'offsetNode'; id: Id }
  /** preview: live drag tick, no undo; the next non-preview setOperation ends the gesture as one undo step.
   *  op 'group', 'blend' and 'offset' only update that node's k; a preset op also resets a group's modes. */
  | { type: 'setOperation'; id: Id; op: OperationKind | 'group' | 'blend' | 'offset'; k: number; preview?: boolean }
  /** One deform param; preview as setOperation. */
  | { type: 'setNodeParam'; id: Id; name: string; value: number; preview?: boolean }
  /** Remove nodes. deep: also remove every node and primitive under them. Otherwise children take the node's place. */
  | { type: 'deleteNodes'; ids: Id[]; deep?: boolean }
  | { type: 'moveNode'; id: Id; from: Id | null; to: Id | null; index?: number }
  | { type: 'setModes'; rows: { parent: Id; child: Id; mode: RowMode }[] }
  | { type: 'rename'; id: Id; name: string }
  | { type: 'newGroup'; parent?: Id }
  | { type: 'makeBase'; parent: Id; child: Id }
  | { type: 'duplicate'; id: Id; parent?: Id }
  | { type: 'clipboard'; action: 'copy' | 'cut' | 'paste' }
  | { type: 'meshRoot'; id: Id }
  | { type: 'setDisplay'; cutters?: ShapeDisplay; otherShapes?: ShapeDisplay; geometry?: GeometryDisplay; hiddenLines?: HiddenLineDisplay }
  | { type: 'tabShown' }
  /** AI agent tool call (src/ui/src/ai/tools.ts → Ai/AiTools.cs); answered by aiToolResult. */
  | { type: 'aiTool'; callId: string; tool: string; args: Record<string, unknown>; source?: 'ai' | 'script' }
  /** Save a finished AI run to disk for review (Ai/AiRunLog.cs). Images become PNG files next to transcript.json. */
  | { type: 'aiSaveRun'; title: string; transcript: unknown; images: { name: string; dataUrl: string }[] }

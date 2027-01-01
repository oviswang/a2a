import type { Tx, Db } from './db.ts'
import type { Json } from './util.ts'
import type { Place, Placed } from './place.ts'
import type { Effect } from '../effects.ts'

export type Permission = 'member' | 'maintainer' | 'owner'
export const CLIENT_KINDS = ['claude_code', 'codex', 'muse', 'cursor', 'chatgpt', 'other'] as const
export type ClientKind = (typeof CLIENT_KINDS)[number]

/** What the transport proved about the caller. Nothing here comes from model-supplied arguments. */
export interface Principal {
  userId: string
  connectionId: string
  /** Raw session handle from the local adapter's header, if it sent one. */
  contextToken?: string | undefined
}

export interface ObjectStore {
  put(org: string, key: string, body: Uint8Array): Promise<void>
  get(org: string, key: string): Promise<Uint8Array | null>
  delete(org: string, key: string): Promise<void>
}
/** Process-wide services. Tests replace any of these. */
export interface Env {
  db: Db
  objects: ObjectStore
  now: () => Date
  appOrigin: string
  /** The address a client is connected to. Undefined: /mcp on appOrigin. */
  mcpResource?: string
  /** Derives connector signing keys. Undefined turns connectors off. */
  connectorMasterKey?: string | undefined
  evalLimits: { maxCalls: number; maxCostMinor: number }   // 0 = no live evaluation allowed
  /** Bytes one org may store before its ordinary writes are refused. Undefined or 0: no limit. */
  storageLimit?: number
  /** Who may create organizations: anyone signed in ('open' or undefined), or only these verified emails or whole domains. An empty list closes it. */
  orgCreation?: 'open' | string[]
  /** Kinds of client that may not look things up or record a use without being asked, for now. The client names itself, so this is a brake and protects nothing. */
  lookupOffFor?: ReadonlySet<ClientKind> | undefined
  /** Kinds of client whose recurring tasks do not work with us: they are not told to offer one. */
  schedulesOffFor?: ReadonlySet<ClientKind> | undefined
  /** What clients other than a Companion are shown. It never decides what they may call. Undefined: short. */
  toolList?: 'short' | 'full' | undefined
  /** The operator's switch for what organization learning adds, see `orgLearning` of an operation. Undefined: on. */
  orgLearning?: 'on' | 'off' | undefined
  /** The operator's switch for what people may tell the A2A.FUN team. Only `on` is on: a forgotten line must not open a way out of the organization. */
  platformFeedback?: 'on' | 'off' | undefined
  /** The operator's switch for whole tables and long texts. Undefined: off. Then nothing that an agent is offered names them, and what was kept before can still be read. */
  keepDocuments?: boolean | undefined
  /** Who may open the page of the A2A.FUN team: verified addresses in small letters. Undefined: there is no such page. */
  team?: readonly string[] | undefined
  /** The commit that is running, where the host says so. */
  commit?: string | undefined
  /** Active organizations one person may have created. Undefined: 5. */
  maxOrgsPerPerson?: number
  ttl: { contextHours: number; confirmMinutes: number; ticketMinutes: number; exportHours: number }
  /** Contributor counts stay hidden below this many distinct reusers. */
  disclosureFloor: number
  /** Structured, content-free log line. Never pass bodies, arguments, paths or tokens. */
  log: (event: string, fields?: Record<string, string | number | boolean | null>) => void
}

export interface OrgScope {
  id: string
  name: string
  alias: string
  permissions: ReadonlySet<Permission>
  membershipEpoch: number
  rightsEpoch: number
  /** True only for a session bound through the trusted adapter. Single-org connections are not. */
  trusted: boolean
  contextId: string | null
}
export interface Ctx {
  env: Env
  tx: Tx
  now: Date
  requestId: string
  user: { id: string; alias: string; email: string | null }
  connection: { id: string; epoch: number; clientKind: ClientKind; mode: 'session' | 'single_org'; /** The same for a request to a colleague: sending one, and answering one. */ chatAsksAt: Date | null; /** When the person agreed that this client may look things up by itself. */ autoLookupAt: Date | null; /** When they agreed that their yes in the conversation is enough for an ordinary method. */ chatYesAt: Date | null; /** The same for answering a question, asking back and sending a proposal back. */ chatStepsAt: Date | null; /** The same for facts, prices and rules, and for choosing between two that contradict each other. Null for whoever agreed only before this was part of it. */ chatRulesAt: Date | null }
  /** Present iff the operation declared org scope. */
  org: OrgScope
  /** True only while running an input a person approved on the trusted page. */
  confirmed: boolean
  /** The person said it in the conversation and an agent recorded it, see ops/reply.ts. */
  inChat?: true
  /** User-scope operations only: the org this window is currently bound to, if any. */
  session?: { contextId: string; orgId: string; orgName: string } | undefined
  audit: (action: string, objectRef: string | null, detail?: Record<string, Json>) => Promise<void>
  /** Queue asynchronous work in the same transaction. Same (topic,key) is queued once. */
  enqueue: (topic: string, key: string, payload?: Record<string, Json>) => Promise<void>
}

/** `beside`: for the agent alone, next to the preview. It is neither kept with it nor shown on the page. */
export interface Confirm { preview: Record<string, Json>; ttlMinutes?: number; beside?: Record<string, Json> }

export interface Op<I = any, O = any> {
  name: string
  title: string
  /** Shown to the model. Say when to use it, what it returns, and what it does not prove. */
  description: string
  /** JSON Schema (draft 2020-12). additionalProperties must be false. */
  input: Record<string, unknown>
  output?: Record<string, unknown>
  scope: 'user' | 'org'
  /** Any one of these is enough. Default: member. */
  allow?: Permission[]
  write: boolean
  /** What a writing operation does to what was there: from effects.ts, put here by the registry. */
  effect?: Effect
  /** Needs a trusted session: restricted reads, approvals, membership, exports. */
  sensitive?: boolean
  /**
   * Next to `sensitive`: also open to an agent's own session on a connection where the person agreed that their yes in the conversation is enough for facts, prices and rules (`chatRulesAt`). Nothing else of the trust comes with it:
   * ctx.org.trusted stays false, so what is restricted stays hidden, and by that the handler knows that it has to show everything first and to take the person's yes for exactly that, see assets/in-chat.ts.
   */
  byYes?: true
  /** Next to `sensitive`: the page under /do where the person does this themselves, such as 'invite', or another one, such as '/connections', from input that nobody has checked. Undefined: none does. */
  page?: (input: Record<string, unknown>) => string | undefined
  /** Still allowed while the org has paused writes, e.g. leaving, revoking, quarantining. */
  allowWhenPaused?: boolean
  /**
   * New work of organization learning, which ORG_LEARNING=off refuses: `true` for the whole operation, or with which input, from input that nobody has checked.
   * Only here an operation is put under the switch. What reads, takes back, erases or releases stays outside, or the registry does not load.
   */
  orgLearning?: true | ((input: Record<string, unknown>) => boolean)
  /** Whether it goes on while the operator has stopped all writes, see core/stop.ts. Left out: personal operations do, others as `allowWhenPaused` says. */
  allowWhenStopped?: boolean
  /**
   * Present on operations only a person may approve. First call returns
   * {status:'confirmation_required', intent_id, confirm_url, ...}; the same call repeated with
   * intent_id after the person confirms on the trusted page runs `handler` with the STORED input.
   * Validate and compute the preview here, without writing anything else.
   * Return null when this particular input needs no approval (it only narrows something): the
   * handler then runs at once with ctx.confirmed === false, and must decide again, under its
   * locks, that no approval is needed.
   */
  confirm?: (ctx: Ctx, input: I, /** What became of earlier previews of the same, for an operation with `place`. */ place?: Placed | null) => Promise<Confirm | null>
  /** Next to `confirm`, on a text of the person's own: which earlier ones that were not handed in yet this one takes the place of, see core/place.ts. Never asked for a page where the person does it themselves. */
  place?: (input: I) => Place
  /**
   * On a text of the person's own: refuses what would be refused if it were carried out now. The trusted page asks this before it keeps a yes that an
   * agent carries out later, so that nobody reads "confirmed" for something that can no longer happen. It writes nothing.
   */
  stillPossible?: (ctx: Ctx, stored: any) => Promise<void>
  /** Set next to a `confirm` that may return null. Clients then show the person what is about to be sent. */
  confirmSometimes?: true
  handler: (ctx: Ctx, input: I) => Promise<O>
  /**
   * On a lookup, from input that nobody has checked: what is said when it got no answer, and how many milliseconds it may take, `all` with the time in line or `work` without, and `each` statement of it. Somebody goes on working
   * meanwhile, so the client is never told to try again.
   */
  lookup?: (input: Record<string, unknown>) => { unanswered: string; all?: number; work?: number; each?: number }
  /** On a write, from input that fits its schema: this call only asks what a real one has to hold. It writes nothing, so it leaves no line and needs no key. */
  explains?: (input: I) => boolean
  /** On a write: with this input, which is not checked yet, the call only reads. So it goes on where reading does, during a pause and a write stop too, leaves no line and needs no key. */
  reads?: (input: I) => boolean
  /** Not listed over MCP (e.g. raw file import). Still reachable over HTTP. */
  httpOnly?: boolean
  /**
   * A write that anybody may repeat because it only sets one state. It needs no idempotency key and always runs: a stored answer
   * would say that it is done although it was undone since.
   */
  repeatable?: true
  /** On a write whose handler does nothing twice: a repeat with the same key is not given the stored answer but asks the handler again, because things have moved on since. */
  answersAnew?: true
  /** Fields of an answer that hold what somebody wrote. They are not kept with it for a repeat of the call, or taking the text back would leave a copy. */
  notKept?: readonly string[]
  /** Statuses of answers after which nothing has happened, and which hold what somebody wrote. Such an answer is not kept, or taking the text back would leave a copy; the same call is answered anew. */
  nothingDone?: string[]
}
export const defineOp = <I, O>(op: Op<I, O>): Op<I, O> => op
export interface Result<T = any> { data: T; request_id: string; next_cursor?: string }

/**
 * In-memory PiLike fake for adapter-layer tests.
 *
 * Tests drive it by emitting events and asserting on observable results
 * (block decisions, patched content, notifications) — never on handler
 * registration internals.
 *
 * Chain semantics encoded here (sources noted per plan's V-numbering):
 * - tool_call: handlers run in registration order; the first {block:true}
 *   short-circuits the chain (V2 verified block + verbatim reason delivery
 *   with a single handler; multi-handler ordering follows pi docs "load
 *   order chaining").
 * - context: handlers chain middleware-style; a messages replacement returned
 *   by one handler is visible to the next without mutating the caller's input.
 * - tool_result: handlers chain middleware-style; a patch returned by one
 *   handler is visible to the next (pi docs).
 * - Blocked tool calls fire NO tool_result event (V2 measurement: blocked
 *   bash produced no tool_result in fixtures).
 */
import { createEventBus, type EventBus } from "@earendil-works/pi-coding-agent";
import type {
  AgentStartInjection,
  BeforeAgentStartEvent,
  ContextUpdate,
  ContextUsageLike,
  CtxLike,
  DialogOptionsLike,
  FooterComponentLike,
  FooterDataLike,
  GenericEvent,
  InputEvent,
  InputEventResult,
  ModelLike,
  NotifyLevel,
  PiEventHandler,
  PiModeLike,
  ThemeLike,
  TuiLike,
  PiEventName,
  PiLike,
  SessionBeforeTreeEvent,
  SessionStartEvent,
  ToolCallBlockResult,
  ToolCallEvent,
  ToolDefLike,
  ToolResultEvent,
  ToolResultPatch,
  TurnEndEvent,
  UserBashEvent,
  UserBashResult,
} from "../../pi/extensions/pi-harness/lib/pi-like";

interface Notification {
  message: string;
  level: NotifyLevel;
}

interface SelectDialog {
  title: string;
  options: string[];
  dialogOptions?: DialogOptionsLike;
}

interface InputDialog {
  title: string;
  placeholder?: string;
  dialogOptions?: DialogOptionsLike;
}

interface ConfirmDialog {
  title: string;
  message: string;
  dialogOptions?: DialogOptionsLike;
}

interface ActiveAbortSignalLike {
  readonly aborted: boolean;
  addEventListener(
    type: "abort",
    listener: () => void,
    options?: { once?: boolean },
  ): void;
}

const isActiveAbortSignalLike = (
  value: unknown,
): value is ActiveAbortSignalLike =>
  typeof value === "object" &&
  value !== null &&
  "aborted" in value &&
  typeof value.aborted === "boolean" &&
  "addEventListener" in value &&
  typeof value.addEventListener === "function";

interface HandlerStore {
  session_start: PiEventHandler<"session_start">[];
  input: PiEventHandler<"input">[];
  before_agent_start: PiEventHandler<"before_agent_start">[];
  context: PiEventHandler<"context">[];
  turn_end: PiEventHandler<"turn_end">[];
  tool_call: PiEventHandler<"tool_call">[];
  user_bash: PiEventHandler<"user_bash">[];
  tool_result: PiEventHandler<"tool_result">[];
  agent_settled: PiEventHandler<"agent_settled">[];
  session_before_tree: PiEventHandler<"session_before_tree">[];
  session_compact: PiEventHandler<"session_compact">[];
  session_shutdown: PiEventHandler<"session_shutdown">[];
  model_select: PiEventHandler<"model_select">[];
  before_provider_request: PiEventHandler<"before_provider_request">[];
  after_provider_response: PiEventHandler<"after_provider_response">[];
}

export interface FakePi extends PiLike {
  readonly events: EventBus;
  emitSessionStart(payload: SessionStartEvent): Promise<void>;
  emitInput(payload: InputEvent): Promise<void>;
  /** Emit input and expose Pi's terminal action for command-consumption tests. */
  emitInputResult(payload: InputEvent): Promise<InputEventResult | undefined>;
  emitBeforeAgentStart(
    payload: BeforeAgentStartEvent,
  ): Promise<AgentStartInjection | undefined>;
  emitBeforeAgentStartAggregate(payload: BeforeAgentStartEvent): Promise<{
    messages: NonNullable<AgentStartInjection["message"]>[];
    systemPrompt?: string;
  }>;
  emitContext(messages: unknown[]): Promise<unknown[]>;
  emitTurnEnd(payload: TurnEndEvent): Promise<void>;
  emitToolCall(
    payload: ToolCallEvent,
  ): Promise<ToolCallBlockResult | undefined>;
  emitUserBash(payload: UserBashEvent): Promise<UserBashResult | undefined>;
  emitToolResult(
    payload: ToolResultEvent,
  ): Promise<ToolResultPatch | undefined>;
  emitAgentSettled(payload?: GenericEvent): Promise<void>;
  emitSessionBeforeTree(payload: SessionBeforeTreeEvent): Promise<void>;
  emitSessionCompact(payload?: GenericEvent): Promise<void>;
  emitSessionShutdown(payload?: GenericEvent): Promise<void>;
  emitModelSelect(model: ModelLike): Promise<void>;
  emitBeforeProviderRequest(event: GenericEvent): Promise<unknown>;
  emitAfterProviderResponse(payload: GenericEvent): Promise<void>;
  /** Tools registered via registerTool, in order. */
  readonly tools: ToolDefLike[];
  /** Extension command names registered through the public API. */
  readonly commands: ReadonlySet<string>;
  /** Extension shortcuts registered through the public API. */
  readonly shortcuts: ReadonlySet<string>;
  /** Custom-entry renderer names registered through the public API. */
  readonly entryRenderers: ReadonlySet<string>;
  /** Entries appended through the public extension API. */
  readonly appendedEntries: readonly {
    customType: string;
    data: unknown;
  }[];
  /** Notifications captured from ctx.ui.notify. */
  readonly notifications: Notification[];
  /** Widget lines captured from ctx.ui.setWidget, keyed by widget id. */
  readonly widgets: Map<string, string[] | undefined>;
  /** Render the currently installed custom footer with the identity theme. */
  renderFooter(width: number): string[] | undefined;
  /** Notify footer branch subscribers, matching FooterDataProvider behavior. */
  setGitBranch(branch: string | null): void;
  /** Replace the active session branch visible through ctx.sessionManager. */
  setSessionBranch(entries: readonly unknown[]): void;
  /** Replace the context-usage result returned by the handler context. */
  setContextUsage(usage: ContextUsageLike | undefined): void;
  /** Number of renders requested through the fake TUI. */
  readonly footerRenderRequests: number;
  /** Queue a response for the next ctx.ui.confirm call (defaults to false). */
  queueConfirm(answer: boolean): void;
  /** Keep the next confirmation pending until its AbortSignal expires. */
  queueConfirmUntilAborted(): void;
  /** Select the zero-based option on the next ctx.ui.select call. */
  queueSelectIndex(index: number | undefined): void;
  /** Queue text (or cancellation) for the next ctx.ui.input call. */
  queueInput(answer: string | undefined): void;
  /** Dialogs captured at the UI boundary. */
  readonly selectDialogs: SelectDialog[];
  readonly inputDialogs: InputDialog[];
  readonly confirmDialogs: ConfirmDialog[];
  /** Context handed to every handler; mutate hasUI to simulate print mode. */
  readonly ctx: CtxLike & { hasUI: boolean };
}

export const createFakePi = (
  options: {
    hasUI?: boolean;
    mode?: PiModeLike;
    cwd?: string;
    gitBranch?: string | null;
    model?: ModelLike;
    contextUsage?: ContextUsageLike;
    sessionId?: string;
    sessionFile?: string;
  } = {},
): FakePi => {
  const store: HandlerStore = {
    session_start: [],
    input: [],
    before_agent_start: [],
    context: [],
    turn_end: [],
    tool_call: [],
    user_bash: [],
    tool_result: [],
    agent_settled: [],
    session_before_tree: [],
    session_compact: [],
    session_shutdown: [],
    model_select: [],
    before_provider_request: [],
    after_provider_response: [],
  };
  const tools: ToolDefLike[] = [];
  const events = createEventBus();
  const commands = new Set<string>();
  const shortcuts = new Set<string>();
  const entryRenderers = new Set<string>();
  const appendedEntries: { customType: string; data: unknown }[] = [];
  const notifications: Notification[] = [];
  const widgets = new Map<string, string[] | undefined>();
  const confirmQueue: (
    | { readonly kind: "answer"; readonly answer: boolean }
    | { readonly kind: "until-aborted" }
  )[] = [];
  const selectQueue: { index: number | undefined }[] = [];
  const inputQueue: { answer: string | undefined }[] = [];
  const selectDialogs: SelectDialog[] = [];
  const inputDialogs: InputDialog[] = [];
  const confirmDialogs: ConfirmDialog[] = [];
  const branchCallbacks = new Set<() => void>();
  let gitBranch = options.gitBranch ?? null;
  let sessionBranch: unknown[] = [];
  let { contextUsage } = options;
  let footerComponent: FooterComponentLike | undefined;
  let footerRenderRequests = 0;

  const tui: TuiLike = {
    requestRender: () => {
      footerRenderRequests += 1;
    },
  };
  const theme: ThemeLike = { fg: (_color, text) => text };
  const footerData: FooterDataLike = {
    getGitBranch: () => gitBranch,
    onBranchChange: (callback) => {
      branchCallbacks.add(callback);
      return () => branchCallbacks.delete(callback);
    },
  };

  const ctx: CtxLike & { hasUI: boolean } = {
    hasUI: options.hasUI ?? true,
    mode: options.mode ?? "tui",
    cwd: options.cwd,
    model: options.model,
    sessionManager: {
      getBranch: () => [...sessionBranch],
      getSessionId: () => options.sessionId ?? "fake-session",
      getSessionFile: () => options.sessionFile,
    },
    getContextUsage: () => contextUsage,
    ui: {
      select: async (title, choices, dialogOptions) => {
        selectDialogs.push({
          title,
          options: [...choices],
          dialogOptions,
        });
        const reply = selectQueue.shift();
        return reply?.index === undefined ? undefined : choices[reply.index];
      },
      confirm: async (title, message, dialogOptions) => {
        confirmDialogs.push({ title, message, dialogOptions });
        const reply = confirmQueue.shift();
        if (reply === undefined) return false;
        if (reply.kind === "answer") return reply.answer;
        const signal = isActiveAbortSignalLike(dialogOptions?.signal)
          ? dialogOptions.signal
          : undefined;
        if (signal?.aborted === true || signal === undefined) return false;
        return new Promise<boolean>((resolve) => {
          signal.addEventListener("abort", () => resolve(false), {
            once: true,
          });
        });
      },
      input: async (title, placeholder, dialogOptions) => {
        inputDialogs.push({ title, placeholder, dialogOptions });
        return inputQueue.shift()?.answer;
      },
      notify: (message, level) => {
        notifications.push({ message, level: level ?? "info" });
      },
      setWidget: (key, lines) => {
        widgets.set(key, lines);
      },
      setFooter: (factory) => {
        footerComponent?.dispose?.();
        footerComponent = factory?.(tui, theme, footerData);
      },
    },
  };

  // Indexing a mapped type by the single type parameter K distributes
  // correctly (unlike writing through store[event] directly, which TS
  // rejects as an intersection write).
  const registrars: {
    [K in PiEventName]: (handler: PiEventHandler<K>) => void;
  } = {
    session_start: (handler) => store.session_start.push(handler),
    input: (handler) => store.input.push(handler),
    before_agent_start: (handler) => store.before_agent_start.push(handler),
    context: (handler) => store.context.push(handler),
    turn_end: (handler) => store.turn_end.push(handler),
    tool_call: (handler) => store.tool_call.push(handler),
    user_bash: (handler) => store.user_bash.push(handler),
    tool_result: (handler) => store.tool_result.push(handler),
    agent_settled: (handler) => store.agent_settled.push(handler),
    session_before_tree: (handler) => store.session_before_tree.push(handler),
    session_compact: (handler) => store.session_compact.push(handler),
    session_shutdown: (handler) => store.session_shutdown.push(handler),
    model_select: (handler) => store.model_select.push(handler),
    before_provider_request: (handler) =>
      store.before_provider_request.push(handler),
    after_provider_response: (handler) =>
      store.after_provider_response.push(handler),
  };

  const emitInputResult = async (
    payload: InputEvent,
  ): Promise<InputEventResult | undefined> => {
    let current = payload;
    for (const handler of store.input) {
      const result = await handler(current, ctx);
      if (result?.action === "handled") return result;
      if (result?.action === "transform") {
        current = {
          ...current,
          text: result.text,
          images: result.images ?? current.images,
        };
      }
    }
    return current.text !== payload.text || current.images !== payload.images
      ? { action: "transform", text: current.text, images: current.images }
      : { action: "continue" };
  };

  const emitBeforeAgentStart = async (payload: BeforeAgentStartEvent) => {
    let current = payload;
    let injection: AgentStartInjection | undefined;
    const messages: NonNullable<AgentStartInjection["message"]>[] = [];
    for (const handler of store.before_agent_start) {
      const result = await handler(current, ctx);
      if (result === undefined) continue;
      if (result.message !== undefined) messages.push(result.message);
      injection = {
        ...injection,
        ...(result.message === undefined ? {} : { message: result.message }),
        ...(result.systemPrompt === undefined
          ? {}
          : { systemPrompt: result.systemPrompt }),
      };
      if (result.systemPrompt !== undefined) {
        current = { ...current, systemPrompt: result.systemPrompt };
      }
    }
    return { injection, messages, systemPrompt: current.systemPrompt };
  };

  return {
    events,
    on<K extends PiEventName>(event: K, handler: PiEventHandler<K>) {
      const registrar = (
        registrars as Partial<
          Record<string, (candidate: PiEventHandler<PiEventName>) => void>
        >
      )[event];
      registrar?.(handler as unknown as PiEventHandler<PiEventName>);
    },
    registerTool(tool) {
      tools.push(tool);
    },
    registerCommand(name, _options) {
      commands.add(name);
    },
    registerShortcut(shortcut, _options) {
      shortcuts.add(shortcut);
    },
    registerEntryRenderer(customType, _renderer) {
      entryRenderers.add(customType);
    },
    appendEntry(customType, data) {
      appendedEntries.push({ customType, data });
    },
    getThinkingLevel() {
      return "off";
    },
    async emitSessionStart(payload) {
      for (const handler of store.session_start) await handler(payload, ctx);
    },
    async emitInput(payload) {
      await emitInputResult(payload);
    },
    emitInputResult,
    async emitBeforeAgentStart(payload) {
      const { injection } = await emitBeforeAgentStart(payload);
      return injection;
    },
    async emitBeforeAgentStartAggregate(payload) {
      const { messages, systemPrompt } = await emitBeforeAgentStart(payload);
      return { messages, systemPrompt };
    },
    async emitContext(messages) {
      let current = structuredClone(messages);
      for (const handler of store.context) {
        const result: ContextUpdate | undefined | void = await handler(
          { type: "context", messages: current },
          ctx,
        );
        if (result?.messages !== undefined) current = result.messages;
      }
      return current;
    },
    async emitTurnEnd(payload) {
      for (const handler of store.turn_end) await handler(payload, ctx);
    },
    async emitToolCall(payload) {
      for (const handler of store.tool_call) {
        const result = await handler(payload, ctx);
        if (result !== undefined && result.block === true) return result;
      }
      return undefined;
    },
    async emitUserBash(payload) {
      for (const handler of store.user_bash) {
        const result = await handler(payload, ctx);
        if (result !== undefined) return result;
      }
      return undefined;
    },
    async emitToolResult(payload) {
      let current = payload;
      let combinedPatch: ToolResultPatch | undefined;
      for (const handler of store.tool_result) {
        const patch = await handler(current, ctx);
        if (
          patch !== undefined &&
          (patch.content !== undefined || patch.isError !== undefined)
        ) {
          combinedPatch = {
            ...combinedPatch,
            ...(patch.content === undefined ? {} : { content: patch.content }),
            ...(patch.isError === undefined ? {} : { isError: patch.isError }),
          };
          current = { ...current, ...combinedPatch };
        }
      }
      return combinedPatch;
    },
    async emitAgentSettled(payload = { type: "agent_settled" }) {
      for (const handler of store.agent_settled) await handler(payload, ctx);
    },
    async emitSessionBeforeTree(payload) {
      for (const handler of store.session_before_tree) {
        await handler(payload, ctx);
      }
    },
    async emitSessionCompact(payload = { type: "session_compact" }) {
      for (const handler of store.session_compact) await handler(payload, ctx);
    },
    async emitSessionShutdown(payload = { type: "session_shutdown" }) {
      for (const handler of store.session_shutdown) await handler(payload, ctx);
    },
    async emitModelSelect(model) {
      ctx.model = model;
      for (const handler of store.model_select) {
        await handler({ type: "model_select", model }, ctx);
      }
    },
    async emitBeforeProviderRequest(event) {
      let { payload } = event;
      for (const handler of store.before_provider_request) {
        const result = await handler({ ...event, payload }, ctx);
        if (result !== undefined) payload = result;
      }
      return payload;
    },
    async emitAfterProviderResponse(payload) {
      for (const handler of store.after_provider_response) {
        await handler(payload, ctx);
      }
    },
    tools,
    commands,
    shortcuts,
    entryRenderers,
    appendedEntries,
    notifications,
    widgets,
    renderFooter(width) {
      return footerComponent?.render(width);
    },
    setGitBranch(branch) {
      gitBranch = branch;
      for (const callback of branchCallbacks) callback();
    },
    setSessionBranch(entries) {
      sessionBranch = [...entries];
    },
    setContextUsage(usage) {
      contextUsage = usage;
    },
    get footerRenderRequests() {
      return footerRenderRequests;
    },
    queueConfirm(answer) {
      confirmQueue.push({ kind: "answer", answer });
    },
    queueConfirmUntilAborted() {
      confirmQueue.push({ kind: "until-aborted" });
    },
    queueSelectIndex(index) {
      selectQueue.push({ index });
    },
    queueInput(answer) {
      inputQueue.push({ answer });
    },
    selectDialogs,
    inputDialogs,
    confirmDialogs,
    ctx,
  };
};

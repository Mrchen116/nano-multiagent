import type { PreparedAction } from './backend.js';
import {
  type BoundWindow,
  type DesktopMcpClient,
  type NavigationLease,
  clickInputSchema,
  dragInputSchema,
  formatDriverActionError,
  keyInputSchema,
  moveInputSchema,
  navigationTTL,
  resolveElementToken,
  runStepsInputSchema,
  scrollInputSchema,
  text,
  typeInputSchema,
  updateBoundRefsFromState,
  validateSafeDesktopKey,
} from './desktop-protocol.js';

export interface DesktopActionContext {
  bound: BoundWindow;
  identity: { pid: number; window_id: number };
  target: { kind: 'window'; pid: number; window_id: number };
  evidence: { pid: number; window_id: number; app: string; title: string; action: string };
  ensureCurrent: (
    bound: BoundWindow,
    input: boolean,
    mode: 'background' | 'foreground',
    signal: AbortSignal,
  ) => Promise<{ screenRecording: boolean }>;
  getClient: (signal: AbortSignal) => Promise<DesktopMcpClient>;
  getNavigation: () => NavigationLease | undefined;
  setNavigation: (lease: NavigationLease | undefined) => void;
}

/** Compile and prepare a batched `run_steps` desktop action with optional post-batch incremental observation. */
export function prepareRunStepsAction(
  ctx: DesktopActionContext,
  input: Record<string, unknown>,
): PreparedAction {
  const { bound, identity, evidence } = ctx;
  const parsed = runStepsInputSchema.parse(input);
  const topDelivery = parsed.delivery_mode ?? 'background';
  let usesForeground = topDelivery === 'foreground';
  const compiledSteps: Array<{ tool: string; args: Record<string, unknown>; token?: string; control?: string }> = [];

  for (const step of parsed.steps) {
    // cua-driver 0.87.0 run_steps binds the window via top-level pid/window_id and rejects
    // per-step `target` combined with top-level pid/window_id.
    if (step.action === 'move') {
      if (!bound.pixels) throw new Error('Take a fresh window screenshot before moving the cursor.');
      compiledSteps.push({
        tool: 'hover',
        args: { x: step.x, y: step.y, delivery_mode: 'background' },
      });
      continue;
    }
    const stepMode = step.delivery_mode ?? topDelivery;
    if (stepMode === 'foreground') usesForeground = true;

    if (step.action === 'click') {
      const valid = clickInputSchema.parse({
        element_token: step.element_token,
        x: step.x,
        y: step.y,
        button: step.button,
        count: step.count,
        delivery_mode: stepMode,
      });
      let control: string | undefined;
      let resolvedToken: string | undefined;
      if (valid.element_token) {
        const resolved = resolveElementToken(bound, valid.element_token);
        resolvedToken = resolved.token;
        control = resolved.control;
      } else if (!bound.pixels) {
        throw new Error('Take a fresh window screenshot before clicking pixel coordinates.');
      }
      compiledSteps.push({
        tool: 'click',
        args: {
          ...(resolvedToken ? { element_token: resolvedToken } : { x: valid.x, y: valid.y }),
          ...(valid.button ? { button: valid.button } : {}),
          ...(valid.count ? { count: valid.count } : {}),
          delivery_mode: stepMode,
        },
        token: resolvedToken,
        control,
      });
      continue;
    }
    if (step.action === 'type') {
      const valid = typeInputSchema.parse({
        element_token: step.element_token,
        x: step.x,
        y: step.y,
        text: step.text,
        replace: step.replace,
        delivery_mode: stepMode,
      });
      let control: string | undefined;
      let resolvedToken: string | undefined;
      if (valid.element_token) {
        const resolved = resolveElementToken(bound, valid.element_token);
        resolvedToken = resolved.token;
        control = resolved.control;
      } else if (!bound.pixels) {
        throw new Error('Take a fresh window screenshot before typing at pixel coordinates.');
      }
      if (valid.replace && resolvedToken) {
        compiledSteps.push({
          tool: 'set_value',
          args: { element_token: resolvedToken, value: valid.text },
          token: resolvedToken,
          control,
        });
      } else {
        compiledSteps.push({
          tool: 'type_text',
          args: {
            ...(resolvedToken ? { element_token: resolvedToken } : { x: valid.x, y: valid.y }),
            text: valid.text,
            delivery_mode: stepMode,
          },
          token: resolvedToken,
          control,
        });
      }
      continue;
    }
    if (step.action === 'scroll') {
      const valid = scrollInputSchema.parse({
        direction: step.direction,
        amount: step.amount,
        x: step.x,
        y: step.y,
        delivery_mode: stepMode,
      });
      if (valid.x !== undefined && !bound.pixels) {
        throw new Error('Take a fresh window screenshot before scrolling at pixel coordinates.');
      }
      compiledSteps.push({
        tool: 'scroll',
        args: {
          direction: valid.direction,
          ...(valid.amount !== undefined ? { amount: valid.amount } : {}),
          ...(valid.x !== undefined ? { x: valid.x, y: valid.y } : {}),
          delivery_mode: stepMode,
        },
      });
      continue;
    }
    if (step.action === 'key') {
      const validated = validateSafeDesktopKey(step.key, step.modifiers);
      compiledSteps.push({
        tool: 'press_key',
        args: {
          key: validated.key,
          ...(validated.modifiers.length > 0 ? { modifiers: validated.modifiers } : {}),
          delivery_mode: stepMode,
        },
      });
    }
  }

  const observeConfig =
    parsed.observe === undefined || parsed.observe === false
      ? undefined
      : parsed.observe === true
        ? { since: 'latest', tree_format: 'elements', include_screenshot: false, max_elements: 150 }
        : {
            ...(parsed.observe.query ? { query: parsed.observe.query } : {}),
            since: parsed.observe.since ?? 'latest',
            tree_format: 'elements',
            include_screenshot: false,
            max_elements: parsed.observe.max_elements ?? 150,
          };

  const access: PreparedAction['access'] = usesForeground ? 'foreground' : 'review';
  return {
    access,
    evidence: JSON.stringify({
      ...evidence,
      step_count: compiledSteps.length,
      tools: compiledSteps.map((s) => s.tool),
      delivery_mode: usesForeground ? 'foreground' : 'background',
      ...(usesForeground ? { foreground_takeover: true } : {}),
    }),
    run: async (runSignal) => {
      await ctx.ensureCurrent(bound, true, usesForeground ? 'foreground' : 'background', runSignal);
      for (const step of compiledSteps) {
        if (step.token && step.control && bound.refs.get(step.token) !== step.control) {
          throw new Error('Control changed. Observe again before acting.');
        }
      }
      try {
        const client = await ctx.getClient(runSignal);
        const moveTool = client.tools?.has('hover') === false && client.tools?.has('move_cursor') ? 'move_cursor' : 'hover';
        // Execute run_steps strictly once without cua-driver's internal `observe` option
        // (cua-driver 0.87.0's internal run_steps observer errors with typed output mismatch
        // on `returned_element_count`); instead fetch a clean post-batch get_window_state when requested.
        const payload: Record<string, unknown> = {
          pid: bound.pid,
          window_id: bound.window_id,
          delivery_mode: topDelivery,
          foreground_fallback: false,
          steps: compiledSteps.map((s) => ({
            tool: s.tool === 'hover' ? moveTool : s.tool,
            args: s.args,
          })),
        };
        const { content, structured } = await client.callWithStructured('run_steps', payload, runSignal);
        ctx.setNavigation(undefined);
        let observationState: Record<string, unknown> | undefined;
        if (observeConfig) {
          const obsResult = await client.callStructured(
            'get_window_state',
            { ...identity, ...observeConfig },
            runSignal,
          );
          const elements = updateBoundRefsFromState(bound, obsResult, observeConfig.since);
          observationState = {
            snapshot_id: bound.snapshotId ?? obsResult.snapshot_id,
            ...(typeof obsResult.since_status === 'string' ? { since_status: obsResult.since_status } : {}),
            elements,
            truncated: obsResult.truncated === true,
          };
        }
        if (structured) {
          return text({
            ...structured,
            ...(observationState ? { observation: { ok: true, state: observationState } } : {}),
          });
        }
        if (observationState) {
          return [...content, ...text({ observation: { ok: true, state: observationState } })];
        }
        return content;
      } catch (error) {
        throw formatDriverActionError(error, usesForeground ? 'foreground' : 'background');
      }
    },
  };
}

/** Validate and prepare a single window input action (`click`, `type`, `drag`, `scroll`, `move`, or `key`). */
export function prepareSingleWindowAction(
  ctx: DesktopActionContext,
  action: string,
  input: Record<string, unknown>,
): PreparedAction {
  const { bound, target, evidence } = ctx;
  let tool: string;
  let args: Record<string, unknown>;
  let control: string | undefined;
  let token: string | undefined;
  let navKey: string | undefined;
  let deliveryMode: 'background' | 'foreground' = 'background';
  let access: PreparedAction['access'] = 'review';

  switch (action) {
    case 'click': {
      const values = clickInputSchema.parse(input);
      deliveryMode = values.delivery_mode ?? 'background';
      if (values.element_token) {
        const resolved = resolveElementToken(bound, values.element_token);
        token = resolved.token;
        control = resolved.control;
        args = {
          element_token: resolved.token,
          ...(values.button ? { button: values.button } : {}),
          ...(values.count ? { count: values.count } : {}),
        };
      } else {
        if (!bound.pixels) throw new Error('Take a fresh window screenshot before clicking pixel coordinates.');
        args = {
          x: values.x,
          y: values.y,
          ...(values.button ? { button: values.button } : {}),
          ...(values.count ? { count: values.count } : {}),
        };
      }
      tool = 'click';
      access = deliveryMode === 'foreground' ? 'foreground' : 'review';
      break;
    }
    case 'type': {
      const values = typeInputSchema.parse(input);
      deliveryMode = values.delivery_mode ?? 'background';
      if (values.element_token) {
        const resolved = resolveElementToken(bound, values.element_token);
        token = resolved.token;
        control = resolved.control;
        if (values.replace) {
          tool = 'set_value';
          args = { pid: bound.pid, element_token: resolved.token, value: values.text };
        } else {
          tool = 'type_text';
          args = { element_token: resolved.token, text: values.text };
        }
      } else {
        if (!bound.pixels) throw new Error('Take a fresh window screenshot before typing at pixel coordinates.');
        tool = 'type_text';
        args = { x: values.x, y: values.y, text: values.text };
      }
      access = deliveryMode === 'foreground' ? 'foreground' : 'review';
      break;
    }
    case 'drag': {
      if (!bound.pixels) throw new Error('Take a fresh window screenshot before dragging.');
      const values = dragInputSchema.parse(input);
      deliveryMode = values.delivery_mode ?? 'background';
      tool = 'drag';
      args = {
        from_x: values.from_x,
        from_y: values.from_y,
        to_x: values.to_x,
        to_y: values.to_y,
        ...(values.button ? { button: values.button } : {}),
      };
      access = deliveryMode === 'foreground' ? 'foreground' : 'review';
      break;
    }
    case 'scroll': {
      const values = scrollInputSchema.parse(input);
      deliveryMode = values.delivery_mode ?? 'background';
      if (values.x !== undefined && !bound.pixels) {
        throw new Error('Take a fresh window screenshot before scrolling at pixel coordinates.');
      }
      tool = 'scroll';
      args = {
        direction: values.direction,
        ...(values.amount !== undefined ? { amount: values.amount } : {}),
        ...(values.x !== undefined ? { x: values.x, y: values.y } : {}),
      };
      access = deliveryMode === 'foreground' ? 'foreground' : 'observe';
      break;
    }
    case 'move': {
      if (!bound.pixels) throw new Error('Take a fresh window screenshot before moving the cursor.');
      args = moveInputSchema.parse(input);
      // cua-driver 0.87.0 renamed move_cursor to hover.
      tool = 'hover';
      access = 'observe';
      break;
    }
    case 'key': {
      const parsed = keyInputSchema.parse(input);
      deliveryMode = parsed.delivery_mode ?? 'background';
      const validated = validateSafeDesktopKey(parsed.key, parsed.modifiers);
      const signature = [...validated.modifiers, validated.key].join('+');
      const currentNav = ctx.getNavigation();
      if (
        deliveryMode === 'background' &&
        validated.isNavigation &&
        currentNav?.window === bound &&
        currentNav.key === signature &&
        currentNav.until > Date.now()
      ) {
        access = 'observe';
      } else {
        access = deliveryMode === 'foreground' ? 'foreground' : 'review';
      }
      if (validated.isNavigation && deliveryMode === 'background') {
        navKey = signature;
      }
      tool = 'press_key';
      args = {
        key: validated.key,
        ...(validated.modifiers.length > 0 ? { modifiers: validated.modifiers } : {}),
      };
      break;
    }
    default:
      throw new Error('Unknown desktop action. Use describe for supported actions.');
  }

  const previousNavigation = ctx.getNavigation();
  return {
    access,
    evidence: JSON.stringify({
      ...evidence,
      control,
      key: navKey ?? (action === 'key' ? args.key : undefined),
      delivery_mode: deliveryMode,
      ...(deliveryMode === 'foreground' ? { foreground_takeover: true } : {}),
    }),
    run: async (runSignal) => {
      await ctx.ensureCurrent(bound, true, deliveryMode, runSignal);
      if (token && control && bound.refs.get(token) !== control)
        throw new Error('Control changed. Observe again before acting.');
      if (
        navKey &&
        access === 'observe' &&
        (ctx.getNavigation() !== previousNavigation || previousNavigation!.until <= Date.now())
      ) {
        throw new Error('Navigation approval expired. Request the action again.');
      }
      try {
        const client = await ctx.getClient(runSignal);
        const resolvedTool =
          tool === 'hover' && client.tools?.has('hover') === false && client.tools?.has('move_cursor')
            ? 'move_cursor'
            : tool;
        const callArgs =
          resolvedTool === 'set_value'
            ? args
            : { ...args, target, delivery_mode: deliveryMode };
        const result = await client.call(resolvedTool, callArgs, runSignal);
        if (navKey && access === 'review') {
          ctx.setNavigation({ window: bound, key: navKey, until: Date.now() + navigationTTL });
        } else if (!navKey) {
          ctx.setNavigation(undefined);
        }
        return result;
      } catch (error) {
        throw formatDriverActionError(error, deliveryMode);
      }
    },
  };
}

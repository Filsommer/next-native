import type { DeviceHub, DeviceInfo, InspectorEvent } from './hub.ts';
import type { WebSocketConnection } from './ws.ts';

/**
 * Chrome DevTools for the native app (SPEC §13). The companion speaks the parts of the DevTools protocol the Elements
 * panel needs: DOM (document, child nodes, paths, box model, live mutations), CSS (matched rules, inherited and
 * computed styles, the CSS chunks as style sheets), Overlay (hover highlight and the element picker, drawn on the
 * device) and the Page/Runtime/Target basics a frontend sends while starting (app logs arrive as console messages).
 * Every answer comes from the device's inspector (`dom`, `inspect`, `highlight`, `inspector` agent calls,
 * Inspector/ in the runtime). Chrome finds the shells at chrome://inspect → Configure… → localhost:<companion port>
 * (`/json/list`); each connected shell is a page target.
 *
 * Node ids are the device's (positive integers, 1 = the document, stable while the element lives) and double as
 * backend node ids. Style sheet ids are the CSS chunks' URL paths.
 */

/** A node as the device's `dom` call returns it. */
interface DeviceNode {
  nodeId: number;
  tag: string;
  attributes?: string[];
  text?: string;
  childCount?: number;
  children?: DeviceNode[];
  route?: string;
}

/** A rule of the device's inspection record (NNInspectorStyles.Rule). */
interface DeviceRule {
  selector: string;
  origin: string;
  matched: boolean;
  at?: string[];
  location?: string;
  declarations: { name: string; value: string; overridden?: boolean }[];
}

interface Sheet { href: string; css: string }

type Params = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Send = (msg: object) => void;

export interface DevToolsOptions {
  hub: DeviceHub;
  /** next dev origin: page URLs and style sheet URLs */
  nextOrigin: string;
  sheets: () => Sheet[];
  version: string;
}

export class DevTools {
  private o: DevToolsOptions;
  private sessions = new Set<Session>();

  constructor(o: DevToolsOptions) {
    this.o = o;
    o.hub.on('inspector', (device, event) => {
      for (const s of this.sessions) if (s.device === device.id) void s.event(event);
    });
    o.hub.on('log', (device, level, msg) => {
      for (const s of this.sessions) if (s.device === device.id) s.log(level, msg);
    });
    o.hub.on('gone', (device) => {
      for (const s of this.sessions) if (s.device === device.id) s.close();
    });
  }

  /** `/json/list`: one page target per connected shell. The frontend's CSP only lets it connect to ws://127.0.0.1:*. */
  targets(host: string): object[] {
    return this.o.hub.list().map((d) => {
      const ws = `127.0.0.1:${host.split(':').pop()}/devtools/page/${encodeURIComponent(d.id)}`;
      return {
        id: d.id,
        type: 'page',
        title: `${d.app ?? 'app'} on ${d.device ?? d.id}`,
        description: 'next-native app (native element tree)',
        url: `${this.o.nextOrigin}${d.route ?? '/'}`,
        devtoolsFrontendUrl: `devtools://devtools/bundled/inspector.html?ws=${ws}`,
        webSocketDebuggerUrl: `ws://${ws}`,
      };
    });
  }

  /** `/json/version` */
  versionInfo(host: string): object {
    return { Browser: `next-native/${this.o.version}`, 'Protocol-Version': '1.3', 'User-Agent': 'next-native', webSocketDebuggerUrl: `ws://${host}/devtools/browser` };
  }

  /** A DevTools frontend connected to `/devtools/page/<device id>`. */
  attach(device: string, ws: WebSocketConnection): void {
    const session = new Session(device, this.o, (msg) => ws.send(msg), () => ws.close());
    this.sessions.add(session);
    ws.on('message', (raw) => void session.receive(raw));
    ws.on('close', () => {
      this.sessions.delete(session);
      session.closed = true;
      // the device stops reporting changes once no frontend watches it
      if (![...this.sessions].some((s) => s.device === device)) void this.o.hub.call('inspector', { observe: false, pick: false }, device).catch(() => {});
      void this.o.hub.call('highlight', { hide: true }, device).catch(() => {});
    });
  }
}

/** What the frontend knows about a node: we diff against it when the device reports a change. */
interface Known { parentId: number; attributes: string[]; text?: string; children?: number[]; childCount: number }

class Session {
  readonly device: string;
  closed = false;
  private o: DevToolsOptions;
  private send: Send;
  private end: () => void;
  private known = new Map<number, Known>();
  private domEnabled = false;
  private syncing: Promise<void> = Promise.resolve();

  constructor(device: string, o: DevToolsOptions, send: Send, end: () => void) {
    this.device = device;
    this.o = o;
    this.send = send;
    this.end = end;
  }

  close(): void {
    this.end();
  }

  private call(method: string, params: object = {}): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    return this.o.hub.call(method, params, this.device);
  }

  private emit(method: string, params: object = {}): void {
    if (!this.closed) this.send({ method, params });
  }

  async receive(raw: string): Promise<void> {
    let msg: { id: number; method: string; params?: Params; sessionId?: string };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    try {
      const result = await this.handle(msg.method, msg.params ?? {});
      if (result === undefined) this.send({ id: msg.id, error: { code: -32601, message: `${msg.method} is not supported by next-native` } });
      else this.send({ id: msg.id, result });
    } catch (e) {
      this.send({ id: msg.id, error: { code: -32000, message: (e as Error).message } });
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async handle(method: string, p: Params): Promise<object | undefined> {
    const frameId = 'main';
    switch (method) {
      // --- start-up basics
      case 'Page.getResourceTree':
      case 'Page.getFrameTree': {
        const frame = { id: frameId, loaderId: 'nn', url: await this.url(), domainAndRegistry: '', securityOrigin: this.o.nextOrigin, mimeType: 'text/html',
          secureContextType: 'Secure', crossOriginIsolatedContextType: 'NotIsolated', gatedAPIFeatures: [] };
        return method === 'Page.getFrameTree' ? { frameTree: { frame } } : { frameTree: { frame, resources: [] } };
      }
      case 'Page.getNavigationHistory':
        return { currentIndex: 0, entries: [{ id: 0, url: await this.url(), userTypedURL: '', title: 'next-native', transitionType: 'link' }] };
      case 'Runtime.enable':
        setTimeout(() => this.emit('Runtime.executionContextCreated', {
          context: { id: 1, origin: this.o.nextOrigin, name: 'next-native', uniqueId: 'nn-1', auxData: { isDefault: true, type: 'default', frameId } },
        }));
        return {};
      case 'Runtime.evaluate':
      case 'Runtime.callFunctionOn':
        return { result: { type: 'string', value: 'next-native: evaluating JavaScript is not supported (use the agent tools)' } };
      case 'Debugger.enable':
        return { debuggerId: 'next-native' };
      case 'Target.getTargetInfo':
        return { targetInfo: { targetId: this.device, type: 'page', title: 'next-native', url: await this.url(), attached: true, canAccessOpener: false } };
      case 'Target.getTargets':
        return { targetInfos: [] };
      case 'Storage.getStorageKeyForFrame':
        return { storageKey: this.o.nextOrigin };

      // --- DOM
      case 'DOM.enable':
        this.domEnabled = true;
        await this.call('inspector', { observe: true });
        return {};
      case 'DOM.getDocument': {
        const doc = (await this.call('dom', { depth: Math.max(2, p.depth ?? 2) })) as DeviceNode;
        this.known.clear();
        return { root: this.node(doc, 0) };
      }
      case 'DOM.requestChildNodes': {
        const node = (await this.call('dom', { nodeId: p.nodeId, depth: p.depth === -1 ? -1 : Math.max(1, p.depth ?? 1) })) as DeviceNode;
        this.setChildNodes(node);
        return {};
      }
      case 'DOM.pushNodesByBackendIdsToFrontend': {
        for (const id of p.backendNodeIds ?? []) await this.reveal(id).catch(() => {});
        return { nodeIds: p.backendNodeIds ?? [] };
      }
      case 'DOM.pushNodeByPathToFrontend':
        return { nodeId: await this.byPath(String(p.path ?? '')) };
      case 'DOM.getNodeForLocation': {
        const { node } = (await this.call('dom', { x: p.x, y: p.y })) as { node: DeviceNode };
        await this.reveal(node.nodeId);
        return { backendNodeId: node.nodeId, nodeId: node.nodeId, frameId };
      }
      case 'DOM.describeNode': {
        const node = (await this.call('dom', { nodeId: p.nodeId ?? p.backendNodeId, depth: p.depth ?? 0 })) as DeviceNode;
        return { node: this.node(node, 0, false) };
      }
      case 'DOM.resolveNode': {
        const id = p.nodeId ?? p.backendNodeId;
        return { object: { type: 'object', subtype: 'node', className: 'HTMLElement', description: `node ${id}`, objectId: `node:${id}` } };
      }
      case 'DOM.requestNode':
        return { nodeId: Number(String(p.objectId).replace('node:', '')) };
      case 'DOM.getBoxModel': {
        const box = (await this.call('box', { nodeId: p.nodeId ?? p.backendNodeId })) as { margin: number[]; border: number[]; padding: number[]; content: number[] };
        const quad = ([x, y, w, h]: number[]) => [x, y, x + w, y, x + w, y + h, x, y + h];
        return { model: { content: quad(box.content), padding: quad(box.padding), border: quad(box.border), margin: quad(box.margin), width: box.border[2], height: box.border[3] } };
      }
      case 'DOM.getOuterHTML': {
        const node = (await this.call('dom', { nodeId: p.nodeId ?? p.backendNodeId, depth: -1 })) as DeviceNode;
        return { outerHTML: html(node) };
      }
      case 'DOM.getTopLayerElements':
      case 'DOM.getNodesForSubtreeByStyle':
      case 'DOM.querySelectorAll':
        return { nodeIds: [] };
      case 'DOM.querySelector':
        return { nodeId: 0 };
      case 'DOM.performSearch':
        return { searchId: 'none', resultCount: 0 };
      case 'DOM.highlightNode':
      case 'Overlay.highlightNode': {
        const id = p.nodeId ?? p.backendNodeId;
        if (id && id !== 1) await this.call('highlight', { nodeId: id });
        return {};
      }
      case 'DOM.hideHighlight':
      case 'Overlay.hideHighlight':
        await this.call('highlight', { hide: true });
        return {};
      case 'Overlay.setInspectMode':
        this.inspecting = p.mode !== 'none';
        await this.call('inspector', { observe: true, pick: this.inspecting });
        return {};

      // --- screencast: the app in DevTools' device pane, from in-app screenshots; clicks tap, the wheel scrolls
      case 'Page.startScreencast':
        this.screencast(p.quality ?? 70, p.maxWidth ?? 800, p.maxHeight ?? 1600);
        return {};
      case 'Page.stopScreencast':
        this.frames = undefined;
        return {};
      case 'Page.screencastFrameAck':
        this.acked?.();
        return {};
      case 'Input.dispatchMouseEvent':
      case 'Input.emulateTouchFromMouseEvent':
        await this.pointer(p);
        return {};

      // --- CSS
      case 'CSS.enable':
        setTimeout(() => {
          for (const sheet of this.o.sheets()) {
            const lines = sheet.css.split('\n');
            this.emit('CSS.styleSheetAdded', { header: {
              styleSheetId: sheet.href, frameId, sourceURL: this.o.nextOrigin + sheet.href, origin: 'regular', title: '', disabled: false,
              isInline: false, isMutable: false, isConstructed: false, startLine: 0, startColumn: 0, length: sheet.css.length,
              endLine: lines.length - 1, endColumn: lines.at(-1)!.length, loadingFailed: false,
            } });
          }
        });
        return {};
      case 'CSS.getStyleSheetText':
        return { text: this.o.sheets().find((s) => s.href === p.styleSheetId)?.css ?? '' };
      case 'CSS.getMatchedStylesForNode':
        return this.matchedStyles(p.nodeId);
      case 'CSS.getComputedStyleForNode': {
        const record = (await this.call('inspect', { nodeId: p.nodeId })) as { computed: [string, string][] };
        return { computedStyle: record.computed.map(([name, value]) => ({ name, value })) };
      }
      case 'CSS.getInlineStylesForNode': {
        const { inlineStyle } = await this.matchedStyles(p.nodeId);
        return { inlineStyle };
      }
      case 'CSS.getPlatformFontsForNode':
        return { fonts: [] };
      case 'CSS.getEnvironmentVariables':
        return { environmentVariables: {} };
      case 'CSS.takeComputedStyleUpdates':
        return { nodeIds: [] };
      case 'CSS.getBackgroundColors':
        return {};
      case 'CSS.getAnimatedStylesForNode':
        return { animationStyles: [] };
    }
    // everything else a frontend turns on while starting (Network, Log, Emulation, Overlay settings, Animation…)
    if (/\.(enable|disable)$|^\w+\.set[A-Z]|^\w+\.(clear|discard|mark|track|start|stop|runIfWaitingForDebugger)/.test(method)) return {};
    return undefined;
  }

  // --- DOM helpers

  /** A device node as a DevTools Node (`known` records what the frontend has; `record` false for describeNode). */
  private node(n: DeviceNode, parentId: number, record = true): object {
    const children = n.children?.map((c) => this.node(c, n.nodeId, record));
    if (record) {
      this.known.set(n.nodeId, { parentId, attributes: n.attributes ?? [], text: n.text, childCount: n.childCount ?? 0,
        children: n.children?.map((c) => c.nodeId) ?? this.known.get(n.nodeId)?.children });
    }
    const base = { nodeId: n.nodeId, backendNodeId: n.nodeId, parentId, nodeValue: '', localName: '' };
    if (n.tag === '#document') {
      return { ...base, nodeType: 9, nodeName: '#document', childNodeCount: n.childCount ?? 0, children, documentURL: this.o.nextOrigin + (n.route ?? '/'),
        baseURL: this.o.nextOrigin + (n.route ?? '/'), xmlVersion: '', compatibilityMode: 'NoQuirksMode' };
    }
    if (n.tag === '#text') return { ...base, nodeType: 3, nodeName: '#text', nodeValue: n.text ?? '' };
    return { ...base, nodeType: 1, nodeName: n.tag.toUpperCase(), localName: n.tag, attributes: n.attributes ?? [], childNodeCount: n.childCount ?? 0,
      ...(children ? { children } : {}) };
  }

  private setChildNodes(n: DeviceNode): void {
    if (!n.children) return;
    const nodes = n.children.map((c) => this.node(c, n.nodeId));
    const k = this.known.get(n.nodeId);
    if (k) k.children = n.children.map((c) => c.nodeId);
    this.emit('DOM.setChildNodes', { parentId: n.nodeId, nodes });
  }

  /** Sends the frontend the path to a node (each ancestor's children) so it can select it. */
  private async reveal(nodeId: number): Promise<void> {
    if (this.known.has(nodeId) || nodeId === 1) return;
    const { path } = (await this.call('dom', { path: nodeId })) as { path: DeviceNode[] };
    for (const ancestor of path) {
      if (!this.known.get(ancestor.nodeId)?.children) this.setChildNodes(ancestor);
    }
  }

  /** `1,HTML,1,BODY,0,DIV` (index, name pairs from the document): DevTools restores its selection with these. */
  private async byPath(path: string): Promise<number> {
    const parts = path.split(',');
    let id = 1;
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const node = (await this.call('dom', { nodeId: id, depth: 1 })) as DeviceNode;
      if (id !== 1 && !this.known.get(id)?.children) this.setChildNodes(node);
      const child = node.children?.filter((c) => c.tag !== '#text')[Number(parts[i])] ?? node.children?.[Number(parts[i])];
      if (!child) break;
      id = child.nodeId;
    }
    return id;
  }

  // --- device events

  async event(e: InspectorEvent): Promise<void> {
    if (e.type === 'inspect-node') {
      await this.reveal(e.nodeId).catch(() => {});
      this.emit('Overlay.inspectNodeRequested', { backendNodeId: e.nodeId });
    } else if (e.type === 'dom-changed' && this.domEnabled) {
      if (e.document) {
        this.known.clear();
        return this.emit('DOM.documentUpdated');
      }
      this.syncing = this.syncing.then(() => this.sync()).catch(() => {});
    }
  }

  /** Brings every node whose children the frontend has up to date: inserts, removals, attributes, text. */
  private async sync(): Promise<void> {
    const expanded = [...this.known].filter(([, k]) => k.children).map(([id]) => id);
    if (!expanded.length) return;
    const { nodes } = (await this.call('dom', { nodes: expanded })) as { nodes: DeviceNode[] };
    const alive = new Set(nodes.map((n) => n.nodeId));
    for (const n of nodes) {
      const k = this.known.get(n.nodeId);
      if (!k?.children || !n.children) continue;
      const before = k.children, after = n.children.map((c) => c.nodeId);
      const kept = before.filter((id) => after.includes(id));
      const sameOrder = kept.join() === after.filter((id) => before.includes(id)).join();
      for (const id of before) {
        if (sameOrder && after.includes(id)) continue;
        this.forget(id);
        this.emit('DOM.childNodeRemoved', { parentNodeId: n.nodeId, nodeId: id });
      }
      after.forEach((id, i) => {
        const child = n.children![i];
        if (sameOrder && before.includes(id)) return this.update(child);
        this.emit('DOM.childNodeInserted', { parentNodeId: n.nodeId, previousNodeId: i ? after[i - 1] : 0, node: this.node(child, n.nodeId) });
      });
      k.children = after;
    }
    for (const id of expanded) if (!alive.has(id) && this.known.has(id)) this.known.get(id)!.children = undefined;
  }

  /** Attribute, text and child-count changes of a node the frontend has. */
  private update(n: DeviceNode): void {
    const k = this.known.get(n.nodeId);
    if (!k) return;
    if (n.tag === '#text' && n.text !== k.text) this.emit('DOM.characterDataModified', { nodeId: n.nodeId, characterData: n.text ?? '' });
    const before = pairs(k.attributes), after = pairs(n.attributes ?? []);
    for (const [name, value] of after) if (before.get(name) !== value) this.emit('DOM.attributeModified', { nodeId: n.nodeId, name, value });
    for (const name of before.keys()) if (!after.has(name)) this.emit('DOM.attributeRemoved', { nodeId: n.nodeId, name });
    if (!k.children && (n.childCount ?? 0) !== k.childCount) this.emit('DOM.childNodeCountUpdated', { nodeId: n.nodeId, childNodeCount: n.childCount ?? 0 });
    Object.assign(k, { attributes: n.attributes ?? [], text: n.text, childCount: n.childCount ?? 0 });
  }

  private forget(id: number): void {
    const k = this.known.get(id);
    this.known.delete(id);
    for (const c of k?.children ?? []) this.forget(c);
  }

  // --- CSS

  private async matchedStyles(nodeId: number) {
    const record = (await this.call('inspect', { nodeId })) as { styles: DeviceRule[]; inherited: { nodeId: number; styles: DeviceRule[] }[] };
    const style = (r: DeviceRule) => this.cssRule(r);
    const split = (rules: DeviceRule[]) => {
      const applying = rules.filter((r) => r.matched);
      const inline = applying.find((r) => r.origin === 'inline');
      return {
        inlineStyle: inline ? { cssProperties: properties(inline), shorthandEntries: [] } : undefined,
        // DevTools wants lowest precedence first and works out what is overridden itself
        matchedCSSRules: applying.filter((r) => r.origin !== 'inline').reverse().map((r) => ({ rule: style(r), matchingSelectors: [0] })),
      };
    };
    const own = split(record.styles);
    // one entry per ancestor, parent first, as DevTools walks parentNode
    const { path } = (await this.call('dom', { path: nodeId })) as { path: DeviceNode[] };
    const byNode = new Map(record.inherited.map((i) => [i.nodeId, i.styles]));
    const inherited = path.slice().reverse().filter((a) => a.nodeId !== 1).map((a) => split(byNode.get(a.nodeId) ?? []));
    return { ...own, pseudoElements: [], inherited, inheritedPseudoElements: [], cssKeyframesRules: [] };
  }

  /**
   * A device rule as a DevTools CSSRule: its sheet and selector range when the side table knew where it came from (the
   * link to the CSS chunk). The style has no range: its declarations are the native values, not the source text, and
   * DevTools would only show declarations with source ranges.
   */
  private cssRule(r: DeviceRule): object {
    const loc = r.location?.match(/^(.*):(\d+):(\d+)$/);
    const sheet = loc && this.o.sheets().find((s) => s.href === loc[1]);
    const range = sheet ? selectorRange(sheet.css, Number(loc![2]) - 1, Number(loc![3]) - 1) : undefined;
    const media = (r.at ?? []).filter((a) => a.startsWith('@media')).map((a) => ({ text: a.slice(6).trim(), source: 'mediaRule', ...(sheet ? { styleSheetId: sheet.href } : {}) }));
    const supports = (r.at ?? []).filter((a) => a.startsWith('@supports')).map((a) => ({ text: a.slice(9).trim(), active: true }));
    const layers = (r.at ?? []).filter((a) => a.startsWith('@layer')).map((a) => ({ text: a.slice(6).trim() }));
    return {
      ...(sheet ? { styleSheetId: sheet.href } : {}),
      selectorList: { selectors: [{ text: r.selector, ...(range ? { range } : {}) }], text: r.selector },
      origin: r.origin === 'user-agent' ? 'user-agent' : 'regular',
      style: { ...(sheet ? { styleSheetId: sheet.href } : {}), cssProperties: properties(r), shorthandEntries: [] },
      ...(media.length ? { media } : {}),
      ...(supports.length ? { supports } : {}),
      ...(layers.length ? { layers } : {}),
    };
  }

  // --- screencast and input

  private inspecting = false;
  private frames?: symbol;
  private acked?: () => void;
  private lastHover = 0;

  /** Frames while the pane is open: one in-app JPEG at a time, the next after DevTools acks it (≥ 200 ms apart). */
  private screencast(quality: number, maxWidth: number, maxHeight: number): void {
    const run = Symbol('screencast');
    this.frames = run;
    void (async () => {
      for (let n = 1; this.frames === run && !this.closed; n++) {
        const started = Date.now();
        try {
          const shot = (await this.call('screenshot', { quality: quality / 100, fit: [maxWidth, maxHeight] })) as { jpeg: string; size: [number, number] };
          const ack = new Promise<void>((resolve) => { this.acked = resolve; setTimeout(resolve, 1000); });
          this.emit('Page.screencastFrame', { data: shot.jpeg, sessionId: n, metadata: {
            offsetTop: 0, pageScaleFactor: 1, deviceWidth: shot.size[0], deviceHeight: shot.size[1], scrollOffsetX: 0, scrollOffsetY: 0, timestamp: Date.now() / 1000,
          } });
          await ack;
        } catch {
          await new Promise((r) => setTimeout(r, 1000)); // no device right now
        }
        await new Promise((r) => setTimeout(r, Math.max(0, 200 - (Date.now() - started))));
      }
    })();
  }

  /** Mouse events in the screencast (device points): taps and scrolling, or the element picker's hover and pick. */
  private async pointer(p: Params): Promise<void> {
    if (this.inspecting && (p.type === 'mouseMoved' || p.type === 'mousePressed')) {
      if (p.type === 'mouseMoved' && Date.now() - this.lastHover < 100) return;
      this.lastHover = Date.now();
      const { node } = (await this.call('dom', { x: p.x, y: p.y }).catch(() => ({ node: null }))) as { node: DeviceNode | null };
      if (!node) return;
      await this.call('highlight', { nodeId: node.nodeId });
      if (p.type === 'mousePressed') {
        this.inspecting = false;
        await this.call('inspector', { pick: false });
        await this.reveal(node.nodeId);
        this.emit('Overlay.inspectNodeRequested', { backendNodeId: node.nodeId });
      }
    } else if (p.type === 'mouseReleased' && !this.inspecting) {
      await this.call('tap', { x: p.x, y: p.y }).catch(() => {});
    } else if (p.type === 'mouseWheel') {
      await this.call('scroll', { dy: p.deltaY ?? 0 }).catch(() => {});
    }
  }

  // --- console

  log(level: string, msg: string): void {
    const type = level === 'error' ? 'error' : level === 'warn' ? 'warning' : level === 'debug' ? 'debug' : 'log';
    this.emit('Runtime.consoleAPICalled', { type, args: [{ type: 'string', value: msg }], executionContextId: 1, timestamp: Date.now() });
  }

  private async url(): Promise<string> {
    const d = this.o.hub.list().find((x: DeviceInfo) => x.id === this.device);
    return this.o.nextOrigin + (d?.route ?? '/');
  }
}

const properties = (r: DeviceRule) => r.declarations.map((d) => ({ name: d.name, value: d.value, text: `${d.name}: ${d.value};`, disabled: false, implicit: false, parsedOk: true }));

function pairs(attrs: string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (let i = 0; i + 1 < attrs.length; i += 2) m.set(attrs[i], attrs[i + 1]);
  return m;
}

/**
 * The selector of the rule at line:column (0-based) of `css`, up to its `{`; an empty range there when the location
 * is a nested declaration list (`@media` inside a rule) rather than a selector.
 */
export function selectorRange(css: string, line: number, column: number): { startLine: number; startColumn: number; endLine: number; endColumn: number } | undefined {
  const lines = css.split('\n');
  if (line >= lines.length) return undefined;
  const offset = lines.slice(0, line).reduce((n, s) => n + s.length + 1, 0) + column;
  let end = offset;
  for (let depth = 0, i = offset; i < css.length; i++) {
    const c = css[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && c === '{') { end = i; break; }
    else if (depth === 0 && (c === ';' || c === '}')) break;
  }
  while (end > offset && /\s/.test(css[end - 1])) end--;
  const position = (o: number) => {
    const before = css.slice(0, o).split('\n');
    return { line: before.length - 1, column: before.at(-1)!.length };
  };
  const s = position(offset), e = position(end);
  return { startLine: s.line, startColumn: s.column, endLine: e.line, endColumn: e.column };
}

/** `DOM.getOuterHTML`: the device subtree as HTML. */
function html(n: DeviceNode): string {
  if (n.tag === '#text') return (n.text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const attrs = pairs(n.attributes ?? []);
  const open = [n.tag, ...[...attrs].map(([k, v]) => (v === '' ? k : `${k}="${v.replace(/"/g, '&quot;')}"`))].join(' ');
  return `<${open}>${(n.children ?? []).map(html).join('')}</${n.tag}>`;
}

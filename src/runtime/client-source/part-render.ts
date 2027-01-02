// Client runtime source: the client renderer. Split out of part-07 when that part reached its per-part cap, and
// joined in part-07's old position by getClientRuntimeSource() in ../index.ts, so the assembled runtime is the same
// characters in the same order: what it renders is a template value - patches, nodes, blocks - and the client
// children those blocks hold.
export const clientRuntimeRender = String.raw`
/**
 * The keys of the element children a block patch brings, in the order they arrive. The transition group pairs these
 * with the keys of the children it already has, so a child it has rendered keeps its node and its state. The server
 * records the same list in the payload for the children it rendered, so both sides answer from data and neither reads
 * a key back out of the DOM.
 */
function blockChildKeys(node, scope, locals) {
  if (!/^[a-z]/.test(String(node.tag || "")) && node.tag !== "component") return undefined;
  const keyAttr = (node.attrs || []).find((attr) => attr.name === "key");
  if (!keyAttr) return undefined;
  const evaluate = (itemLocals) => stringifyValue(
    keyAttr.kind === "static" ? keyAttr.value : evaluateExpression(keyAttr.value, scope, itemLocals),
  );
  if (!node.for) return [evaluate(locals)];
  const items = evaluateExpression(node.for.source, scope, locals);
  const entries = Array.isArray(items) ? items : [];
  return entries.map((item, index) => {
    const nextLocals = { ...locals, [node.for.value]: item };
    if (node.for.index) nextLocals[node.for.index] = index;
    return evaluate(nextLocals);
  });
}

function renderClientPatches(template, scope, styleScopeId, scopeId, moduleId) {
  const patches = [];
  collectPatches(template, scope, {}, patches, styleScopeId, scopeId, moduleId);
  return patches;
}

function collectPatches(nodes, scope, locals, patches, styleScopeId, scopeId, moduleId) {
  for (const node of nodes) {
    if (node.type === "interpolation") {
      patches.push({ type: "text", id: node.bindingId, value: stringifyValue(evaluateExpression(node.expression, scope, locals)) });
      continue;
    }
    if (node.type !== "element") {
      continue;
    }
    if (node.for) {
      patches.push({
        type: "block",
        id: node.for.blockId,
        value: renderNode(node, scope, locals, styleScopeId, scopeId, moduleId).replace(BLOCK_WRAPPER_PATTERN, ""),
        keys: blockChildKeys(node, scope, locals),
      });
      continue;
    }
    if (node.if) {
      // A block whose condition is false holds no children, so it reports no keys - the same shape the server sends
      // (index.ts, collectPatches). Sending the child keys here told the transition group that the outgoing children
      // were still present, so nothing was removed: the element was rewritten to the empty render with no leave
      // transition and no unmountVueIslands on the child.
      const branchTaken = Boolean(evaluateExpression(node.if.expression, scope, locals));
      patches.push({
        type: "block",
        id: node.if.blockId,
        value: renderNode(node, scope, locals, styleScopeId, scopeId, moduleId, branchTaken).replace(BLOCK_WRAPPER_PATTERN, ""),
        keys: branchTaken ? blockChildKeys(node, scope, locals) : [],
      });
      continue;
    }
    if (node.html) {
      patches.push({ type: "html", id: node.html.bindingId, value: sanitizeHtml(evaluateExpression(node.html.expression, scope, locals)) });
    }
    const normalizedTag = String(node.tag || "").toLowerCase();
    if (normalizedTag === "teleport") {
      for (const attr of node.attrs) {
        if (
          attr.kind !== "dynamic"
          || !attr.bindingId
          || !["to", "disabled", "defer"].includes(attr.name)
        ) continue;
        const value = evaluateExpression(attr.value, scope, locals);
        patches.push({
          type: "attr",
          id: attr.bindingId,
          attr: "data-rx-teleport-" + attr.name,
          value: attr.name === "to"
            ? normalizeClientTeleportPatchTarget(value)
            // null, not "": an empty string is a value now, so the marker has to say "absent" explicitly.
            : (isClientTeleportBooleanEnabled(value) ? "true" : null)
        });
      }
    } else if (normalizeTransitionBoundaryTagName(node.tag) === "transition" || normalizeTransitionBoundaryTagName(node.tag) === "transition-group") {
      for (const attr of node.attrs) {
        if (attr.name === "name" && attr.kind === "dynamic" && attr.bindingId) {
          patches.push({
            type: "attr",
            id: attr.bindingId,
            attr: "data-rx-transition",
            value: normalizeClientTransitionName(evaluateExpression(attr.value, scope, locals))
          });
        }
      }
    } else if (isClientComponentTag(node.tag)) {
      // A component outside a v-if/v-for block was rendered by the server and is already in the page, so the
      // parent's re-render sends it the props it now has instead of rendering a placeholder for it.
      const ordinal = patches.filter((existing) => existing.type === "child").length;
      patches.push({ type: "child", id: scopeId + ":" + ordinal, ordinal, tag: node.tag, props: clientChildProps(node, scope, locals) });
    } else if (node.tag !== "ResuxImg" && node.tag !== "ResuxPicture" && node.tag !== "ResuxVideo") {
      for (const attr of node.attrs) {
        // A key is compiled data, never markup: it reaches the transition group through the block payload.
        if (attr.name === "key") continue;
        if (attr.kind === "dynamic" && attr.bindingId) {
          const attrName = nativeAttributeName(node, attr.name);
          const attrValue = evaluateExpression(attr.value, scope, locals);
          patches.push({ type: "attr", id: attr.bindingId, attr: attrName, value: attrValue == null || isFalseBooleanAttributeValue(attrName, attrValue)
            ? null
            : stringifyAttributeValue(attrName, attrValue) });
          if (attrName === "ref") {
            const refText = typeof attrValue === "string" ? attrValue.trim() : "";
            patches.push({ type: "attr", id: attr.bindingId, attr: "data-rx-ref", value: refText ? scopeId + ":" + refText : null });
          }
        }
      }
    }
    collectPatches(node.children, scope, locals, patches, styleScopeId, scopeId, moduleId);
    // Slot content belongs to this (the parent) scope, so its bindings are patched here. Content of a scoped slot
    // reads the child's slot props, which only the child's own render can supply, so it is not patched from here.
    if (node.slots) {
      for (const slotName of Object.keys(node.slots)) {
        if (node.slots[slotName].param) continue;
        collectPatches(node.slots[slotName].children, scope, locals, patches, styleScopeId, scopeId, moduleId);
      }
    }
  }
}

// v-for iterates arrays. A plain object renders nothing, which used to happen with no sign at all, so in
// development the render names the expression and the module instead of leaving an empty list to puzzle over.
const warnedObjectFor = new Set();
function warnObjectForExpression(expression, moduleId) {
  if (!isClientDevMode()) return;
  const key = moduleId + ":" + expression;
  if (warnedObjectFor.has(key)) return;
  warnedObjectFor.add(key);
  console.warn('[resux] rx-for="' + expression + '" in ' + moduleId + ' was given an object, so it rendered nothing. v-for iterates arrays only: use Object.entries(...) or a computed array.');
}

function renderNode(node, scope, locals, styleScopeId, scopeId, moduleId, resolvedIf) {
  if (node.type === "text") {
    return escapeHtml(node.value);
  }
  if (node.type === "interpolation") {
    return '<span data-rx-text="' + scopeId + ':' + node.bindingId + '">' + escapeHtml(stringifyValue(evaluateExpression(node.expression, scope, locals))) + '</span>';
  }
  if (node.for) {
    const items = evaluateExpression(node.for.source, scope, locals);
    if (!Array.isArray(items) && items !== null && typeof items === "object") {
      warnObjectForExpression(node.for.source, moduleId);
    }
    const previousInFor = clientRenderInFor;
    clientRenderInFor = true;
    const rendered = Array.isArray(items)
      ? items.map((item, index) => {
          const nextLocals = { ...locals, [node.for.value]: item };
          if (node.for.index) nextLocals[node.for.index] = index;
          return renderElement({ ...node, for: undefined, if: undefined }, scope, nextLocals, styleScopeId, scopeId, moduleId);
        }).join("")
      : "";
    clientRenderInFor = previousInFor;
    return wrapRenderedBlock(node.tag, scopeId, node.for.blockId, rendered);
  }
  if (node.if) {
    // resolvedIf is the answer when the caller has already evaluated the condition. A condition is an expression, so
    // it can be impure; evaluating it twice can take one branch for the keys and the other for the value, and the patch
    // then describes a block that never existed.
    const shown = resolvedIf === undefined ? Boolean(evaluateExpression(node.if.expression, scope, locals)) : resolvedIf;
    const rendered = shown
      ? renderElement({ ...node, if: undefined }, scope, locals, styleScopeId, scopeId, moduleId)
      : "";
    return wrapRenderedBlock(node.tag, scopeId, node.if.blockId, rendered);
  }
  return renderElement(node, scope, locals, styleScopeId, scopeId, moduleId);
}

// Components inside client-rendered blocks (v-if / v-for). The block renderer is synchronous, so a
// component becomes a placeholder first. mountClientChildren then imports the component module on demand,
// creates a client-only scope (ids c1, c2, ... never clash with server ids s*), renders its template and
// swaps the placeholder for the real nodes. Scopes are released when their nodes leave the document.
let clientChildCounter = 0;
const pendingClientChildren = new Map();
const clientChildRoots = new Map();
const clientChildMeta = new Map();
const clientSlotProviders = new Map();
let clientRenderInFor = false;

// A component tag in a compiled template, whether or not its module is in the payload: a capitalised tag is a
// component, the same rule the compiler uses. The props patch this decides on is a no-op when the parent has no
// child scope at that position, so an unknown capitalised tag costs nothing.
function isClientComponentTag(tag) {
  const name = String(tag || "");
  return /^[A-Z]/.test(name) || name === "component";
}

function clientBlockComponentModuleId(tag) {
  const payload = globalThis.__RESUX__;
  const ids = payload && payload.componentIds;
  return ids && Object.prototype.hasOwnProperty.call(ids, tag) ? ids[tag] : "";
}

// The props a component tag carries, with kebab-case names camelized like Vue does.
function clientChildProps(node, scope, locals) {
  const props = {};
  for (const attr of node.attrs) {
    if (attr.name === "key") continue;
    const value = attr.kind === "static" ? attr.value : evaluateExpression(attr.value, scope, locals);
    const name = String(attr.name).replace(/-([a-zA-Z0-9])/g, (_, char) => char.toUpperCase());
    props[name] = value;
  }
  return props;
}

// The modifiers the inline bootstrap acts on, and therefore the only ones an event-level attribute may carry.
const EVENT_LEVEL_MODIFIERS = new Set(["prevent", "passive", "stop"]);

function renderClientChildPlaceholder(node, moduleId, scope, locals, styleScopeId, scopeId, parentModuleId) {
  const props = clientChildProps(node, scope, locals);
  let key = "";
  let hasKey = false;
  for (const attr of node.attrs) {
    if (attr.name !== "key") continue;
    key = String(attr.kind === "static" ? attr.value : evaluateExpression(attr.value, scope, locals));
    hasKey = true;
  }
  if (clientRenderInFor && !hasKey && isClientDevMode()) {
    console.warn("[resux] <" + node.tag + "> inside v-for has no :key. Its state is matched by position, so reordering the list can move state to the wrong item.");
  }
  // Slot content is rendered by the parent (its scope and locals), like the server renderer does. Slots
  // without params are rendered once here and reused. Scoped slots depend on the child's props, so the
  // provider renders them on demand and the child is never reused (its slot html key is unique).
  let provider = null;
  let slotHtml = "";
  const clientSlotDefinitions = node.slots
    ? node.slots
    : (node.children && node.children.some((child) => child.type !== "text" || child.value.trim().length > 0) ? { default: { children: node.children } } : null);
  if (clientSlotDefinitions) {
    const definitions = clientSlotDefinitions;
    const cached = {};
    for (const slotName of Object.keys(definitions)) {
      const definition = definitions[slotName];
      if (definition.param) {
        slotHtml += "scoped:" + slotName + ":" + (++clientChildCounter) + ";";
        continue;
      }
      cached[slotName] = definition.children.map((child) => renderNode(child, scope, locals, styleScopeId, scopeId, parentModuleId)).join("");
      slotHtml += slotName + ":" + cached[slotName] + ";";
    }
    provider = (slotName, slotProps) => {
      if (!Object.prototype.hasOwnProperty.call(definitions, slotName)) return undefined;
      if (Object.prototype.hasOwnProperty.call(cached, slotName)) return cached[slotName];
      const definition = definitions[slotName];
      const slotLocals = bindClientSlotLocals(definition.param, slotProps, locals);
      return definition.children.map((child) => renderNode(child, scope, slotLocals, styleScopeId, scopeId, parentModuleId)).join("");
    };
  }
  let emits = null;
  if (node.events && node.events.length > 0) {
    emits = {};
    for (const event of node.events) {
      const binding = { handler: scopeId + ":" + parentModuleId + ":" + event.handler };
      if (event.locals && event.locals.length > 0) {
        binding.locals = {};
        for (const name of event.locals) {
          if (Object.prototype.hasOwnProperty.call(locals, name) && locals[name] !== undefined) binding.locals[name] = locals[name];
        }
      }
      emits[normalizeEmitName(event.name)] = binding;
    }
  }
  const rootAttrs = [];
  const nativeByName = new Map();
  for (const event of node.events || []) {
    if (event.native) nativeByName.set(event.name, [...(nativeByName.get(event.name) || []), event]);
  }
  for (const [eventName, events] of nativeByName) {
    const markers = events.map((event) => scopeId + ':' + parentModuleId + ':' + event.handler);
    rootAttrs.push('data-rx-on-' + eventName + '="' + markers.join(" ") + '"');
    const localsEntries = events.map((event) => JSON.stringify(Object.fromEntries(
      (event.locals || []).filter((name) => Object.hasOwn(locals, name) && locals[name] !== undefined).map((name) => [name, locals[name]])
    )));
    if (events.some((event) => event.locals && event.locals.length)) {
      rootAttrs.push('data-rx-locals-' + eventName + '=\"' + escapeAttribute(events.length === 1 ? localsEntries[0] : '[' + localsEntries.join(",") + ']') + '\"');
    }
    const union = [...new Set(events.flatMap((event) => (event.modifiers || []).filter((modifier) => EVENT_LEVEL_MODIFIERS.has(modifier))))];
    const each = events.map((event) => (event.modifiers || []).join(","));
    if (events.length === 1) {
      // One handler keeps its own full list, the shape every page already wrote.
      if (each[0].length > 0) rootAttrs.push('data-rx-mod-' + eventName + '="' + escapeAttribute(each[0]) + '"');
    } else {
      if (union.length > 0) rootAttrs.push('data-rx-mod-' + eventName + '="' + escapeAttribute(union.join(",")) + '"');
      if (each.some((entry) => entry.length > 0)) rootAttrs.push('data-rx-mod-' + eventName + '-each="' + escapeAttribute(each.join("|")) + '"');
    }
  }
  // Attributes that may fall through to the child's root; the child's declared props filter them once it is loaded.
  const fallthrough = [];
  for (const attr of node.attrs) {
    if (attr.name === "key" || attr.name === "ref" || attr.name === "is" || String(attr.name).indexOf("v-") === 0) continue;
    const value = attr.kind === "static" ? attr.value : evaluateExpression(attr.value, scope, locals);
    fallthrough.push({ name: String(attr.name), value, dynamic: attr.kind !== "static", bindingId: attr.bindingId });
  }
  const id = "c" + (++clientChildCounter);
  pendingClientChildren.set(id, { moduleId, tag: node.tag, props, key, hasKey, slotHtml, provider, emits, rootAttrs, fallthrough, parentScopeId: scopeId, parentStyleScopeId: styleScopeId });
  return '<span data-rx-child="' + id + '"></span>';
}

// Mirrors the server: undeclared attributes of a component tag fall through to the child's root element.
function clientFallthroughAttrs(component, fallthrough, parentScopeId, parentStyleScopeId) {
  if (component.inheritAttrs === false) return parentStyleScopeId ? [parentStyleScopeId + '=""'] : [];
  if (!fallthrough) return [];
  const declared = Array.isArray(component.declaredProps)
    ? new Set(component.declaredProps.map((name) => String(name).replace(/-([a-zA-Z0-9])/g, (_, char) => char.toUpperCase())))
    : null;
  const attrs = [];
  for (const item of fallthrough) {
    const name = item.name;
    const byName = name === "class" || name === "style" || name === "id" || name.indexOf("aria-") === 0 || name.indexOf("data-") === 0;
    const normalized = name.replace(/-([a-zA-Z0-9])/g, (_, char) => char.toUpperCase());
    if (declared ? declared.has(normalized) : !byName) continue;
    const empty = item.dynamic && (item.value === false || item.value === null || item.value === undefined);
    const kind = name === "class" ? "fc" : name === "style" ? "fs" : "fa";
    if (!item.dynamic && kind !== "fa") attrs.push('data-rx-' + kind + '-static="' + escapeAttribute(stringifyAttributeValue(name, item.value)) + '"');
    if (item.dynamic && item.bindingId) {
      attrs.push('data-rx-' + kind + '-' + parentScopeId + '-' + item.bindingId + '="' + (kind === "fa" || empty ? "" : escapeAttribute(stringifyAttributeValue(name, item.value))) + '"');
    }
    if (empty) continue;
    attrs.push(name + '="' + escapeAttribute(stringifyAttributeValue(name, item.value)) + '"');
  }
  if (parentStyleScopeId) attrs.push(parentStyleScopeId + '=""');
  return attrs;
}

async function mountClientChildren(root) {
  const host = root && root.querySelectorAll ? root : document;
  const placeholders = Array.from(host.querySelectorAll("[data-rx-child]"));
  if (host !== document && host.matches && host.matches("[data-rx-child]")) placeholders.unshift(host);
  await Promise.all(placeholders.map((placeholder) => mountClientChild(placeholder)));
}

async function mountClientChild(placeholder) {
  const id = placeholder.getAttribute("data-rx-child");
  const entry = pendingClientChildren.get(id);
  if (!entry) return;
  pendingClientChildren.delete(id);
  const payload = globalThis.__RESUX__;
  if (!placeholder.isConnected || !payload || !payload.modules || !payload.scopes) return;
  // A swapped payload makes the mount stale; re-hand the placeholder, or drop it.
  const stale = () => {
    if (globalThis.__RESUX__ === payload) return false;
    const nextId = clientBlockComponentModuleId(entry.tag);
    if (nextId && placeholder.isConnected) {
      pendingClientChildren.set(id, { ...entry, moduleId: nextId });
      const host = placeholder.parentNode;
      void mountClientChildren(host && host.nodeType === 1 ? host : document);
    }
    return true;
  };
  try {
    const component = await importComponent(entry.moduleId, payload.modules, devImportRevision);
    if (stale()) return;
    const serialized = { id, moduleId: entry.moduleId, props: serializeProps(entry.props), state: {}, globalStateKeys: [], asyncData: {} };
    beginScopeMount(id);
    let record;
    try {
      record = await component.createScope(serialized, payload.route);
    } finally {
      endScopeMount(id);
    }
    if (stale() || !placeholder.isConnected) return;
    if (entry.provider) clientSlotProviders.set(id, entry.provider);
    const rootAttrs = clientFallthroughAttrs(component, entry.fallthrough, entry.parentScopeId, entry.parentStyleScopeId).concat(entry.rootAttrs);
    const html = rootAttrs.length > 0 ? component.injectRootAttrs(component.renderHtml(record), rootAttrs) : component.renderHtml(record);
    const state = component.serialize(record);
    scopeCache.set(id, record);
    payload.scopes[id] = { ...serialized, props: state.props, state: state.state, asyncData: state.asyncData, globalStateKeys: record.globalStateKeys ? [...record.globalStateKeys] : [] };
    if (entry.emits) payload.scopes[id].emits = entry.emits;
    const template = document.createElement("template");
    template.innerHTML = html;
    const parent = placeholder.parentNode;
    const nodes = Array.from(template.content.childNodes);
    clientChildRoots.set(id, nodes);
    clientChildMeta.set(id, { component, tag: entry.tag, key: entry.hasKey ? "k:" + entry.key : "", propsJson: stableChildJson(entry.props), slotHtml: entry.slotHtml, emitsJson: JSON.stringify(entry.emits) + JSON.stringify(entry.rootAttrs) });

    placeholder.replaceWith(template.content);
    registerDelegatedEventsFromDom(parent && parent.nodeType === 1 ? parent : document);
    await Promise.all(nodes.filter((child) => child.nodeType === 1).map((child) => mountClientChildren(child)));
    await drainComponentEmits(id, record);
  } catch (error) {
    placeholder.replaceWith(document.createComment("resux-child-error"));
    dispatchManagedEvent(typeof document !== "undefined" ? document : null, "resux:handler-error", {
      event: "mount",
      scopeId: id,
      handler: entry.tag,
      message: error instanceof Error ? error.message : String(error)
    });
  }
}

// A block normally renders inside <span data-rx-block>. Table rows, cells and sections cannot sit in a span (the
// HTML parser moves it out of the table), so those blocks use a comment range instead.
const TABLE_BLOCK_TAGS = new Set(["thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup", "col"]);
const BLOCK_LEVEL_CONTENT_TAGS = new Set(["address", "article", "aside", "blockquote", "details", "dialog", "div", "dl", "dd", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "ul", "video", "audio", "canvas", "iframe", "noscript", "template", "select", "option", "textarea", "picture"]);
const BLOCK_WRAPPER_PATTERN = /^(?:<span[^>]*>|<!--rx-block:[^>]*-->)|(?:<\/span>|<!--\/rx-block-->)$/g;

// The wrapper kind comes from the block's own tag, never from what it currently renders, so hiding a block and
// showing it again cannot change the wrapper. This has to agree with the server's wrapRenderedBlock exactly.
function wrapRenderedBlock(tag, scopeId, blockId, rendered) {
  const ownTag = String(tag).toLowerCase();
  if (TABLE_BLOCK_TAGS.has(ownTag) || BLOCK_LEVEL_CONTENT_TAGS.has(ownTag) || /^[A-Z]/.test(String(tag))) {
    return "<!--rx-block:" + scopeId + ":" + blockId + "-->" + rendered + "<!--/rx-block-->";
  }
  return '<span data-rx-block="' + scopeId + ':' + blockId + '">' + rendered + '</span>';
}

// Where a comment-range block (table rows, cells and sections) sits: the nodes between <!--rx-block:KEY--> and its
// matching <!--/rx-block-->. The same key can appear more than once when the block is inside another v-for.
function findBlockRanges(key) {
  const ranges = [];
  const walker = document.createTreeWalker(document, 128);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.data !== "rx-block:" + key) continue;
    const nodes = [];
    let depth = 0;
    let end = null;
    for (let next = node.nextSibling; next; next = next.nextSibling) {
      if (next.nodeType === 8) {
        if (next.data.startsWith("rx-block:")) depth++;
        else if (next.data === "/rx-block") {
          if (depth === 0) { end = next; break; }
          depth--;
        }
      }
      nodes.push(next);
    }
    if (end) ranges.push({ start: node, end, nodes });
  }
  return ranges;
}

// One way to ask which block owns a node. A block is either wrapped in an element (span data-rx-block) or sits
// between <!--rx-block:KEY--> comments, and both answers have to look the same to a caller, so this returns a key
// that is identical for an element block and a comment-range block, and "" when the node is in no block at all.
// Every block-ownership question goes through here, so there is one place to change rather than a fourth caller
// to forget. An element wrapper is checked first, which keeps the meaning the callers had before ranges existed:
// a node inside a nested span block belongs to that block, not to a range around it.
//
// The range half must not walk the document per call: a block patch asks this once per child it holds, so a
// document-wide walk here costs children multiplied by the whole page. Callers that already have a block in hand
// build one index per patch (buildBlockRangeIndex) and pass it in; a caller with no block in hand falls back to
// rangeOwnerOf, which only looks at the node's own preceding siblings and its ancestors.
function blockOwnerKey(node, rangeIndex) {
  const element = node && node.nodeType === 1 ? node : node && node.parentElement;
  if (element && typeof element.closest === "function") {
    const owner = element.closest("[data-rx-block]");
    if (owner) return "el:" + owner.getAttribute("data-rx-block");
  }
  if (rangeIndex) return ownerKeyFromIndex(rangeIndex, node);
  const range = rangeOwnerOf(node);
  return range ? "range:" + range.key : "";
}

// Cost, measured on a 500-child comment-range block, one re-render: 2137 ms when this walked the document
// per child, 12.5 ms in Chromium with the index built once here, against 0.6 ms on main. What is left is one walk over the block's own content per
// re-render, not one per child. If that ever has to go, the compiler knows which nodes belong to which block
// when it creates them, so ownership could be written into a WeakMap at creation: O(1) per child, and the
// walk leaves the design instead of getting cheaper.
// The comment ranges inside one block, read once per patch. Only pages that use comment-range blocks ever build
// one: an element-wrapped block passes no index at all and keeps the cheap element path it had before ranges
// existed. The markers are read in document order so a range nested inside another is found as the innermost one.
function buildBlockRangeIndex(roots) {
  if (!Array.isArray(roots) || typeof document === "undefined" || typeof document.createTreeWalker !== "function") return null;
  const open = [];
  const index = [];
  for (const root of roots) {
    if (!root) continue;
    if (root.nodeType === 8) {
      const data = root.data;
      if (data.startsWith("rx-block:")) open.push({ key: data.slice("rx-block:".length), start: root });
      else if (data === "/rx-block" && open.length > 0) { const range = open.pop(); range.end = root; index.push(range); }
      continue;
    }
    if (root.nodeType !== 1) continue;
    const walker = document.createTreeWalker(root, 128);
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      const data = current.data;
      if (data.startsWith("rx-block:")) { open.push({ key: data.slice("rx-block:".length), start: current }); continue; }
      if (data !== "/rx-block" || open.length === 0) continue;
      const range = open.pop();
      range.end = current;
      index.push(range);
    }
  }
  return index.length > 0 ? index : null;
}

// The innermost indexed range that encloses the node. Later starts win, which is the nested range.
function ownerKeyFromIndex(index, node) {
  if (!index || !node) return "";
  let best = null;
  for (const range of index) {
    if (!range.end) continue;
    if (!(range.start.compareDocumentPosition(node) & 4)) continue;
    if (!(range.end.compareDocumentPosition(node) & 2)) continue;
    if (!best || (best.start.compareDocumentPosition(range.start) & 4)) best = range;
  }
  return best ? "range:" + best.key : "";
}

// The innermost comment range around the node, found without walking the document: at each level, scan the
// node's preceding siblings for the nearest start marker that no closing marker after it has closed. The first
// one found from the node upwards is the innermost range. Cost is bounded by the node's own siblings and depth.
function rangeOwnerOf(node) {
  if (!node || node.nodeType === undefined) return null;
  let closed = 0;
  for (let current = node; current; current = current.parentNode) {
    for (let sibling = current.previousSibling; sibling; sibling = sibling.previousSibling) {
      if (sibling.nodeType !== 8) continue;
      const data = sibling.data;
      if (data === "/rx-block") { closed++; continue; }
      if (!data.startsWith("rx-block:")) continue;
      if (closed > 0) { closed--; continue; }
      return { key: data.slice("rx-block:".length), start: sibling };
    }
  }
  return null;
}

function blockKeyOfRange(range) {
  return range && range.start ? "range:" + String(range.start.data).slice("rx-block:".length) : "";
}

function blockScopeContains(block, node) {
  if (!Array.isArray(block)) return block.contains(node);
  return block.some((root) => root === node || (root.nodeType === 1 && root.contains(node)));
}

function rangeNodesBetween(start, end) {
  const nodes = [];
  for (let node = start.nextSibling; node && node !== end; node = node.nextSibling) nodes.push(node);
  return nodes;
}

// Re-renders one comment-range block: the old nodes go, the new markup is parsed in the parent's own context (so
// <tr> and <td> survive) and put back between the markers. Client children held across the patch are restored.
function patchBlockRange(range, value) {
  const parent = range.start.parentNode;
  const held = clientChildRoots.size > 0 || globalThis.__RESUX__?.componentIds ? holdClientChildrenOfBlock(range.nodes, blockKeyOfRange(range)) : null;
  for (const node of range.nodes) {
    if (node.nodeType === 1) {
      cleanupManagedTeleports(node);
      unmountVueIslands(node);
    }
    node.remove();
  }
  const host = parent.cloneNode(false);
  host.innerHTML = value;
  while (host.firstChild) parent.insertBefore(host.firstChild, range.end);
  reconcileDefaultTeleportTarget();
  if (held) restoreClientChildrenOfBlock(rangeNodesBetween(range.start, range.end), held);
}

// A block patch re-renders the whole block. Client-created children inside it are held aside in a
// fragment, then put back in place of their new placeholder when the key (or, unkeyed, the position
// among same-tag siblings) and the props match, so their state survives unrelated updates and reorders.
function holdClientChildrenOfBlock(block, blockKey) {
  // One index per patch, built only for a comment-range block: an element block keeps the element path alone.
  const rangeIndex = Array.isArray(block) ? buildBlockRangeIndex(block) : null;
  const key = blockKey || blockOwnerKey(block, rangeIndex);
  adoptServerChildrenOfBlock(block, key, rangeIndex);
  const held = [];
  for (const [id, nodes] of clientChildRoots) {
    const first = nodes[0];
    if (!first || !first.isConnected || !blockScopeContains(block, first)) continue;
    // A child that a block nested inside this one owns is that block's to hold, whether this block is an element
    // or a range, so the question is asked in one place and answered the same way for both.
    if (blockOwnerKey(first, rangeIndex) !== key) continue;
    held.push({ id, nodes, meta: clientChildMeta.get(id) });
  }
  if (held.length === 0) return held;
  // Unkeyed children are matched by position, so the order must be the DOM order, not the order they were registered in.
  if (held.length > 1) held.sort((a, b) => (a.nodes[0].compareDocumentPosition(b.nodes[0]) & 4 ? -1 : 1));
  const holder = document.createDocumentFragment();
  for (const entry of held) for (const node of entry.nodes) holder.appendChild(node);
  held.holder = holder;
  return held;
}

// Keyed components the server rendered inside a block are wrapped in <!--rx-c:SCOPE:KEY--> ... <!--/rx-c-->.
// The first time the block re-renders, those children are registered like client-created ones (same scope,
// same DOM nodes) so a child that still has the same key, props and emits is put back instead of being
// created again, and its state survives. Children with slot content, nested markers or unreadable
// scopes are left alone and are created fresh, as before.
function adoptServerChildrenOfBlock(block, blockKey, rangeIndex) {
  const payload = globalThis.__RESUX__;
  if (!payload || !payload.scopes || typeof document.createTreeWalker !== "function") return;
  const range = Array.isArray(block);
  const ownerKey = blockKey || blockOwnerKey(block, rangeIndex);
  const comments = [];
  for (const root of range ? block : [block]) {
    if (range && root.nodeType === 8) comments.push(root);
    if (root.nodeType !== 1) continue;
    const walker = document.createTreeWalker(root, 128);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) comments.push(node);
  }
  const found = [];
  let open = null;
  let depth = 0;
  for (const node of comments) {
    const data = node.data;
    if (data.startsWith("rx-c:")) {
      if (depth === 0) open = node;
      depth++;
    } else if (data === "/rx-c" && depth > 0) {
      depth--;
      if (depth === 0 && open && open.parentNode === node.parentNode) found.push([open, node]);
      if (depth === 0) open = null;
    }
  }
  for (const [start, end] of found) {
    const parts = start.data.split(":");
    const id = parts[1];
    const scope = payload.scopes[id];
    // The ownership question has to be asked before the markers are taken out: once the comment is detached it no
    // longer sits in the range, and the answer would be that nobody owns it.
    const childOwnerKey = blockOwnerKey(start, rangeIndex);
    const nodes = [];
    for (let node = start.nextSibling; node && node !== end; node = node.nextSibling) nodes.push(node);
    start.remove();
    end.remove();
    if (!scope || childOwnerKey !== ownerKey || nodes.length === 0 || scope.slots || clientChildRoots.has(id)) continue;
    // "rx-c:SCOPE::TAG:N" marks an unkeyed child: it is matched by position among same-tag siblings.
    const byPosition = parts.length === 5 && parts[2] === "";
    let key = parts.slice(2).join(":");
    try { key = decodeURIComponent(key); } catch (error) { /* keep the raw key */ }
    clientChildRoots.set(id, nodes);
    clientChildMeta.set(id, { server: true, tag: byPosition ? parts[3] : undefined, pos: byPosition ? Number(parts[4]) : undefined, moduleId: scope.moduleId, key: byPosition ? "" : "k:" + key, propsJson: stableChildJson(withoutKey(scope.props)), emitsJson: JSON.stringify(scope.emits || null) });
  }
}

function withoutKey(props) {
  const out = {};
  for (const name of Object.keys(props || {})) if (name !== "key") out[name] = props[name];
  return out;
}

// A child re-renders when its props change, and the decision compares a string. JSON turns a Map and a Set into {},
// so a changed Map compared equal to the old one; those values get a shape here, plain values stringify as before.
function childPropsKey(value, seen) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function") return { $t: "function" };
    if (typeof value === "symbol") return { $t: "symbol", v: String(value) };
    if (typeof value === "bigint") return { $t: "bigint", v: value.toString() };
    if (typeof value === "number" && !Number.isFinite(value)) return { $t: "number", v: String(value) };
    if (value === undefined) return { $t: "undefined" };
    return value;
  }
  if (seen.has(value)) return { $t: "circular" };
  seen.add(value);
  if (value instanceof Date) return { $t: "date", v: Number.isNaN(value.getTime()) ? "invalid" : value.toISOString() };
  if (value instanceof Map) {
    return { $t: "map", v: Array.from(value.entries()).map(([key, entry]) => [childPropsKey(key, seen), childPropsKey(entry, seen)]) };
  }
  if (value instanceof Set) return { $t: "set", v: Array.from(value.values()).map((entry) => childPropsKey(entry, seen)) };
  if (value instanceof RegExp) return { $t: "regexp", v: String(value) };
  if (Array.isArray(value)) return value.map((entry) => childPropsKey(entry, seen));
  const sorted = {};
  for (const prop of Object.keys(value).sort(compareCodeUnits)) sorted[prop] = childPropsKey(value[prop], seen);
  return sorted;
}

function stableChildJson(value) {
  return JSON.stringify(childPropsKey(value, new Set()));
}

function restoreClientChildrenOfBlock(block, held) {
  if (!held || held.length === 0) return;
  const byKey = new Map();
  const unkeyedCount = new Map();
  for (const entry of held) {
    const meta = entry.meta;
    if (!meta) continue;
    let slot = meta.key;
    if (meta.server && !slot && !meta.tag) continue;
    if (!slot) {
      // A server child keeps the position the server gave it, so a sibling that was not adopted leaves a gap.
      const n = meta.server && Number.isInteger(meta.pos) ? meta.pos : unkeyedCount.get(meta.tag) || 0;
      unkeyedCount.set(meta.tag, n + 1);
      slot = "i:" + meta.tag + ":" + n;
    }
    byKey.set(slot, entry);
  }
  const seen = new Map();
  const updates = [];
  const placeholders = [];
  for (const root of Array.isArray(block) ? block : [block]) {
    if (root.nodeType !== 1) continue;
    if (Array.isArray(block) && root.hasAttribute("data-rx-child")) placeholders.push(root);
    placeholders.push(...root.querySelectorAll("[data-rx-child]"));
  }
  for (const placeholder of placeholders) {
    const id = placeholder.getAttribute("data-rx-child");
    const pending = pendingClientChildren.get(id);
    if (!pending) continue;
    let slot = pending.hasKey ? "k:" + pending.key : "";
    if (!slot) {
      const n = seen.get(pending.tag) || 0;
      seen.set(pending.tag, n + 1);
      slot = "i:" + pending.tag + ":" + n;
    }
    const old = byKey.get(slot);
    if (old && old.meta.server) {
      if (old.meta.moduleId !== pending.moduleId || pending.slotHtml || pending.rootAttrs.length > 0) continue;
      if (old.meta.emitsJson !== JSON.stringify(pending.emits || null)) continue;
      if (old.meta.propsJson !== stableChildJson(serializeProps(pending.props))) continue;
      byKey.delete(slot);
      pendingClientChildren.delete(id);
      for (const node of old.nodes) placeholder.parentNode.insertBefore(node, placeholder);
      placeholder.remove();
      continue;
    }
    if (!old || old.meta.tag !== pending.tag || old.meta.slotHtml !== pending.slotHtml || old.meta.emitsJson !== JSON.stringify(pending.emits) + JSON.stringify(pending.rootAttrs)) continue;
    const nextPropsJson = stableChildJson(pending.props);
    const propsChanged = old.meta.propsJson !== nextPropsJson;
    if (propsChanged && !canUpdateClientChildProps(old)) continue;

    byKey.delete(slot);
    pendingClientChildren.delete(id);
    for (const node of old.nodes) placeholder.parentNode.insertBefore(node, placeholder);
    placeholder.remove();
    if (propsChanged) updates.push([old, pending.props, nextPropsJson]);
  }
  // Patching can mount pending placeholders of this block, so it runs after every held child is back in place.
  for (const update of updates) updateClientChildProps(update[0], update[1], update[2]);
}

// A held child whose props changed keeps its state and DOM: the new props are written into its scope and
// the child renders again in place, so only the bindings that changed are patched. Setup code that copied a
// prop into its own ref or computed reads the old value (props are plain values, not refs).
function canUpdateClientChildProps(entry) {
  return Boolean(entry.meta && entry.meta.component && typeof entry.meta.component.render === "function" && scopeCache.get(entry.id));
}

function updateClientChildProps(entry, nextProps, nextPropsJson) {
  const record = scopeCache.get(entry.id);
  const component = entry.meta.component;
  const payload = globalThis.__RESUX__;
  try {
    const target = record.props;
    for (const name of Object.keys(target)) delete target[name];
    Object.assign(target, nextProps);
    entry.meta.propsJson = nextPropsJson;
    const patches = component.render(record);
    const serialized = component.serialize(record);
    if (payload && payload.scopes && payload.scopes[entry.id]) {
      payload.scopes[entry.id].props = serialized.props;
      payload.scopes[entry.id].state = serialized.state;
    }
    applyPatches(entry.id, patches);
  } catch (error) {
    console.error("[resux] Failed to update props of client-created component " + entry.meta.tag + ".", error);
  }
}

// The server render records which scope rendered each component (parentScopeId), so a parent's re-render can
// reach the child it already has. Children of one parent keep the order they were rendered in.
function clientChildScopeId(parentScopeId, ordinal, tag) {
  const payload = globalThis.__RESUX__;
  if (!payload || !payload.scopes) return "";
  for (const id of Object.keys(payload.scopes)) {
    const scope = payload.scopes[id];
    if (!scope || scope.parentScopeId !== parentScopeId) continue;
    // A child that a block rendered belongs to that block's own re-render, not to the parent's position list.
    // Skipping it here only keeps the parent's ordinals lined up with the children it rendered itself; the
    // block still gives its child new props through its own patch, so block children keep updating.
    if (scope.childInBlock || isBlockChildScope(id)) continue;
    // The server recorded the position and tag of each child it rendered, which is the same order the
    // browser counts them in. The order of the scope records is not that order: a component the server did
    // not render has no record, and matching by record order wrote one child's props into another.
    if (scope.childOrdinal !== ordinal) continue;
    if (tag && scope.childTag && scope.childTag !== tag) continue;
    return id;
  }
  return "";
}

// A server-rendered child inside a block is held and re-rendered by that block, so it is not one of the
// parent's own children for the parent's ordinal list.
function isBlockChildScope(id) {
  const nodes = clientChildRoots.get(id);
  if (!nodes) return false;
  for (const node of nodes) {
    if (blockOwnerKey(node)) return true;
  }
  return false;
}

// A component that the server rendered keeps its DOM and state; when the parent re-renders with different props
// it renders again in place, the same way a component inside a block does when its props change.
async function refreshClientChildProps(parentScopeId, patch) {
  const payload = globalThis.__RESUX__;
  const childId = clientChildScopeId(parentScopeId, patch.ordinal, patch.tag);
  if (!childId) {
    // No child of this parent sits at that position. Guessing one is what wrote another child's props into
    // it, so the child keeps the DOM it has and a development build says which one could not be identified.
    if (globalThis.__RESUX_DEV__) {
      console.warn("[resux] Could not find the <" + patch.tag + "> at position " + patch.ordinal + " under scope " + parentScopeId + ", so it kept its current content.");
    }
    return;
  }
  if (!payload || !payload.scopes[childId]) return;
  const scopeRecord = payload.scopes[childId];
  try {
    // Through the shared mount, so a click that resumes this same child while the refresh is importing joins it
    // instead of creating a second record. The import is async, and the same pass can drop this child's scope: a block
    // it lives in may have re-rendered and released it while the module loaded, so the record is checked again here and
    // the child is left to the block that owns it.
    const resumed = await mountScopeOnce(childId, scopeRecord.moduleId, payload.scopes[childId], payload);
    if (!resumed || globalThis.__RESUX__ !== payload || !payload.scopes[childId]) return;
    const component = resumed.component;
    const record = resumed.record;
    const declared = Array.isArray(component.declaredProps)
      ? new Set(component.declaredProps.map((name) => String(name).replace(/-([a-zA-Z0-9])/g, (_, char) => char.toUpperCase())))
      : null;
    const nextProps = {};
    for (const name of Object.keys(patch.props || {})) {
      if (!declared || declared.has(name)) nextProps[name] = patch.props[name];
    }
    const nextJson = stableChildJson(nextProps);
    if (stableChildJson(record.props) === nextJson) return;
    // A prop refresh can be this child's first render in the browser. Like a resumed event, it must prepare the
    // supplied slot before rendering its outlet, or the outlet patches the server HTML to its fallback.
    if (scopeRecord.slots) {
      await prepareSlotProviders(childId);
      if (payload !== globalThis.__RESUX__ || payload.scopes[childId] !== scopeRecord) return;
    }
    updateClientChildProps({ id: childId, meta: { component, tag: patch.tag, propsJson: stableChildJson(record.props) } }, nextProps, nextJson);
  } catch (error) {
    console.error("[resux] Failed to give <" + patch.tag + "> its new props.", error);
  }
}

function releaseDetachedClientChildren() {
  const payload = globalThis.__RESUX__;
  for (const [id, nodes] of Array.from(clientChildRoots)) {
    if (nodes.some((node) => node.isConnected)) continue;
    clientChildRoots.delete(id);
    clientChildMeta.delete(id);
    clientSlotProviders.delete(id);
    disposeScopeRecord(scopeCache.get(id));
    scopeCache.delete(id);
    if (payload && payload.scopes) delete payload.scopes[id];
  }
}

const unsafeClientTransitionContainerTags = new Set(`;

export type ResuxResumeHandler = (...args: unknown[]) => unknown | Promise<unknown>;
export type ResuxResumeModule = Record<string, unknown>;

export interface ResuxResumeLoadContext {
    signal: AbortSignal;
}

export type ResuxResumeModuleLoader = (
  context?: ResuxResumeLoadContext,
) => Promise<ResuxResumeModule>;

export interface ResuxResumeManifestEntry {
  id: string;
  module: string;
  exportName: string;
}

export interface ResuxResumeRegistration extends ResuxResumeManifestEntry {
  load: ResuxResumeModuleLoader;
}

export interface ResuxResumeRegistryOptions {
    loadTimeoutMs?: number;
}

const DEFAULT_RESUME_LOAD_TIMEOUT_MS = 30_000;
const MAX_RESUME_LOAD_TIMEOUT_MS = 2_147_483_647;

export class ResuxResumeLoadTimeoutError extends Error {
  readonly handlerId: string;
  readonly timeoutMs: number;

  constructor(handlerId: string, timeoutMs: number) {
    super(`Timed out loading resumable handler ${handlerId} after ${timeoutMs}ms.`);
    this.name = "ResuxResumeLoadTimeoutError";
    this.handlerId = handlerId;
    this.timeoutMs = timeoutMs;
  }
}

function normalizeLoadTimeout(value: number | undefined): number {
  const timeoutMs = value ?? DEFAULT_RESUME_LOAD_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > MAX_RESUME_LOAD_TIMEOUT_MS) {
    throw new RangeError(
      `loadTimeoutMs must be a finite non-negative number no greater than ${MAX_RESUME_LOAD_TIMEOUT_MS}.`,
    );
  }
  return timeoutMs;
}

export class ResuxResumeHandlerRegistry {
  readonly #entries = new Map<string, ResuxResumeRegistration>();
  readonly #generations = new Map<string, number>();
  readonly #handlers = new Map<string, ResuxResumeHandler>();
  readonly #pending = new Map<string, Promise<ResuxResumeHandler>>();
  readonly #loadTimeoutMs: number;

  constructor(options: ResuxResumeRegistryOptions = {}) {
    this.#loadTimeoutMs = normalizeLoadTimeout(options.loadTimeoutMs);
  }

    register(entry: ResuxResumeRegistration): void {
    if (!entry.id) throw new Error("Resume handler id must not be empty.");
    if (!entry.exportName) throw new Error(`Resume handler ${entry.id} must declare an export name.`);

    const storedEntry: ResuxResumeRegistration = {
      id: entry.id,
      module: entry.module,
      exportName: entry.exportName,
      load: entry.load,
    };

    this.#entries.set(storedEntry.id, storedEntry);
    this.#generations.set(storedEntry.id, (this.#generations.get(storedEntry.id) ?? 0) + 1);
    this.#handlers.delete(storedEntry.id);
    this.#pending.delete(storedEntry.id);
  }

    registerMany(entries: ResuxResumeRegistration[]): void {
    for (const entry of entries) this.register(entry);
  }

    has(id: string): boolean {
    return this.#entries.has(id);
  }

    async #loadModule(id: string, entry: ResuxResumeRegistration): Promise<ResuxResumeModule> {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const modulePromise = new Promise<ResuxResumeModule>((resolve) => {
      resolve(entry.load({ signal: controller.signal }));
    });

    if (this.#loadTimeoutMs === 0) return await modulePromise;

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        const error = new ResuxResumeLoadTimeoutError(id, this.#loadTimeoutMs);
        reject(error);
        controller.abort(error);
      }, this.#loadTimeoutMs);
    });

    try {
      return await Promise.race([modulePromise, timeoutPromise]);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }

    async load(id: string): Promise<ResuxResumeHandler> {
    const cached = this.#handlers.get(id);
    if (cached) return cached;

    const active = this.#pending.get(id);
    if (active) return active;

    const entry = this.#entries.get(id);
    if (!entry) throw new Error(`Unknown resumable handler ${id}.`);
    const generation = this.#generations.get(id);

    const pending = this.#loadModule(id, entry).then((module) => {
      const hasExport = Object.hasOwn(module, entry.exportName);
      const handler = hasExport ? module[entry.exportName] : undefined;
      if (typeof handler !== "function") {
        throw new Error(
          `Resumable handler ${id} expected function export ${entry.exportName} from ${entry.module}.`,
        );
      }

      const resolved = handler as ResuxResumeHandler;
      if (this.#generations.get(id) === generation) {
        this.#handlers.set(id, resolved);
      }
      return resolved;
    });

    if (this.#generations.get(id) === generation) {
      this.#pending.set(id, pending);
    }
    try {
      return await pending;
    } finally {
      if (this.#pending.get(id) === pending) {
        this.#pending.delete(id);
      }
    }
  }

    async run(id: string, ...args: unknown[]): Promise<unknown> {
    const handler = await this.load(id);
    return handler(...args);
  }

    preload(id: string): Promise<void> {
    return this.load(id).then(() => undefined);
  }
}

export function createResumeHandlerRegistry(
  entries: ResuxResumeRegistration[] = [],
  options: ResuxResumeRegistryOptions = {},
): ResuxResumeHandlerRegistry {
  const registry = new ResuxResumeHandlerRegistry(options);
  registry.registerMany(entries);
  return registry;
}


export const RESUX_RESUME_BOOTSTRAP_MAX_EVENT_NAMES = 32;
export const RESUX_RESUME_BOOTSTRAP_MAX_EVENT_NAME_LENGTH = 64;

export interface ResuxResumeBootstrapOptions {
  eventNames: string[];
  runtimeSrc?: string;
  deferEnhancements?: boolean;
  deferVueIslands?: boolean;
}

const DEFAULT_RUNTIME_SRC = "/__resux/runtime-client.mjs";

function normalizeResumeBootstrapOptions(
  options: ResuxResumeBootstrapOptions,
): { eventNames: string[]; runtimeSrc: string } {
  const eventNames = [...new Set(
    options.eventNames
      .map((name) => String(name || "").trim())
      .filter((name) => /^[\w:-]+$/.test(name)),
  )];
  if (eventNames.length > RESUX_RESUME_BOOTSTRAP_MAX_EVENT_NAMES) {
    throw new RangeError(
      `Resume bootstrap supports at most ${RESUX_RESUME_BOOTSTRAP_MAX_EVENT_NAMES} distinct event types.`,
    );
  }
  const oversizedEventName = eventNames.find(
    (name) => name.length > RESUX_RESUME_BOOTSTRAP_MAX_EVENT_NAME_LENGTH,
  );
  if (oversizedEventName) {
    throw new RangeError(
      `Resume bootstrap event names must be at most ${RESUX_RESUME_BOOTSTRAP_MAX_EVENT_NAME_LENGTH} characters.`,
    );
  }
  const runtimeSrc = options.runtimeSrc?.trim() || DEFAULT_RUNTIME_SRC;

  return { eventNames, runtimeSrc };
}

// The page root is in the parsed document, so a page that opted into resumeAtLoad can mount at DOMContentLoaded.
// Waiting for the load event adds the image and web-font wait to the window where the page still shows server
// markup. Only a page carrying the marker runs this block, and getStaticResumeBootstrapSource() swaps this line back
// to the load event for every page that does not, so their bytes and script hash do not change.
// The interaction ceiling, inside __rxScheduleTarget below: Promise.race covers the load and the mount, so a load that
// never finishes cannot leave the early listeners armed and eat every later key press. What the ceiling ends is the
// listening, not the press. earlyCancel() takes the early listeners off, and every queued interaction is replayed
// through __rxReplayInteraction into the target as it stands at that moment: the child path recorded from the press is
// walked again, and a child that is missing by then sends the replay to the boundary itself, so the press lands on the
// container rather than on the control it was aimed at. The ceiling does not cancel the load - __rxActivateTarget is
// chained to the load, not to this branch - so a load that finishes later still mounts the island, after the replay.
// The queue is dropped in one place only, the catch: there a load or an activation rejected, and the retry is re-armed.
//
// The hold itself, in the delegated listener below, is bounded and never swallowed. A held click is released to the
// browser when the runtime reports a failure, when the watchdog marks the page failed, and at a five second bound; five
// rather than the eager page's three because here the runtime download starts at the click. Two things also cancel the
// navigation a held click was going to make: a listener that calls preventDefault after this one has blocked the click,
// which is why the hold wraps preventDefault to record it, and a same-document navigation that happens while the click
// is held, which is why the hold records the URL it was taken on and compares it before navigating. Both checks live in
// one place each, at the release and at the hand-over, and the reasoning is here rather than in the shipped text
// because it costs bytes there and nothing here.
//
// It is written here rather than beside the race because this text ships inside every page's inline bootstrap, where a
// strict CSP pins it by hash; see tests/resume-bootstrap-byte-identity.test.ts.

export function getResumeBootstrapSource(options: ResuxResumeBootstrapOptions): string {
  const { eventNames, runtimeSrc } = normalizeResumeBootstrapOptions(options);
  const source = `const __rxEvents=${JSON.stringify(eventNames)};
const __rxRuntime=${JSON.stringify(runtimeSrc)};
const __rxRoot=document.documentElement;
const __rxResume=(s)=>{__rxRoot.dataset.rxResume=s};
__rxResume("pending");
globalThis.__rxWatch=setTimeout(()=>{if(__rxRoot.dataset.rxResume!=="resumed"){__rxResume("failed");__rxReleaseHeldClick();console.warn("[resux] the client runtime did not start: its script failed to load or it never registered.")}},10000);
const __rxDeferEnhancements=${options.deferEnhancements === true};
const __rxDeferVueIslands=${options.deferVueIslands === true};
const __rxCleanups=[];
let __rxActive=true;
let __rxRuntimePromise;
let __rxRuntimeAttempt=0;
function __rxFindTarget(start,attr){
  let node=start && start.nodeType===1 ? start : start && start.parentElement;
  while(node){
    if(typeof node.hasAttribute==="function" && node.hasAttribute(attr)) return node;
    node=node.parentElement;
  }
  return null;
}
function __rxMods(target,name){
  const raw=target && target.getAttribute ? target.getAttribute("data-rx-mod-"+name) : "";
  return raw ? raw.split(",").map((value)=>value.trim()).filter(Boolean) : [];
}
function __rxMouseMatches(event,mods){
  const buttons=mods.filter((mod)=>mod==="left" || mod==="middle" || mod==="right");
  if(!buttons.length) return true;
  return buttons.some((mod)=>mod==="left" ? event.button===0 : mod==="middle" ? event.button===1 : event.button===2);
}
function __rxKeyMatches(event,mods){
  const aliases={enter:"Enter",tab:"Tab",delete:["Delete","Backspace"],esc:"Escape",escape:"Escape",space:" ",up:"ArrowUp",down:"ArrowDown",left:"ArrowLeft",right:"ArrowRight"};
  const keys=mods.filter((mod)=>Object.prototype.hasOwnProperty.call(aliases,mod));
  if(!keys.length) return true;
  return keys.some((mod)=>{
    const expected=aliases[mod];
    return Array.isArray(expected) ? expected.includes(event.key) : event.key===expected;
  });
}
function __rxMatches(event,mods,name,target){
  if(mods.includes("self") && event.target!==target) return false;
  if(mods.includes("ctrl") && !event.ctrlKey) return false;
  if(mods.includes("shift") && !event.shiftKey) return false;
  if(mods.includes("alt") && !event.altKey) return false;
  if(mods.includes("meta") && !event.metaKey) return false;
  if(mods.includes("exact")){
    const expected=new Set(mods.filter((mod)=>mod==="ctrl" || mod==="shift" || mod==="alt" || mod==="meta"));
    if(event.ctrlKey!==expected.has("ctrl")) return false;
    if(event.shiftKey!==expected.has("shift")) return false;
    if(event.altKey!==expected.has("alt")) return false;
    if(event.metaKey!==expected.has("meta")) return false;
  }
  if((name==="click" || name==="mousedown" || name==="mouseup") && !__rxMouseMatches(event,mods)) return false;
  if(name.startsWith("key") && !__rxKeyMatches(event,mods)) return false;
  return true;
}
function __rxCleanup(){
  if(!__rxActive) return;
  __rxActive=false;
  while(__rxCleanups.length) __rxCleanups.pop()();
}
function __rxRuntimeRequest(){
  if(__rxRuntimeAttempt===0) return __rxRuntime;
  const separator=__rxRuntime.includes("?") ? "&" : "?";
  return __rxRuntime+separator+"rx_retry="+__rxRuntimeAttempt;
}
function __rxLoad(){
  if(!__rxRuntimePromise){
    const request=__rxRuntimeRequest();
    __rxRuntimePromise=import(request).catch((error)=>{
      __rxRuntimePromise=undefined;
      __rxRuntimeAttempt+=1;
      throw error;
    });
  }
  return __rxRuntimePromise;
}
let __rxFailureReported=false;
let __rxHeldClick=null;
function __rxReleaseHeldClick(){
  const held=__rxHeldClick;
  __rxHeldClick=null;
  if(held&&!held.__rxCancelled&&location.href===held.__rxFrom){held.__rxReleased=true;location.assign(held.__rxHref);}
}
function __rxReportFailure(error){
  if(__rxFailureReported) return;
  __rxFailureReported=true;
  __rxResume("failed");
  __rxReleaseHeldClick();
  if(typeof console==="undefined"||!console.warn) return;
  console.warn("[resux] The client runtime failed to start, so this page stays as rendered and its interactions do nothing. Check the runtime chunk URL and the page CSP.",error);
}
function __rxCapture(name){
  return name==="focus"
    || name==="blur"
    || name==="mouseenter"
    || name==="mouseleave"
    || name==="pointerenter"
    || name==="pointerleave"
    || name==="load"
    || name==="error"
    || name==="loadstart"
    || name==="loadedmetadata"
    || name==="loadeddata"
    || name==="canplay"
    || name==="lazy-load-start"
    || name==="lazy-load-complete"
    || name==="invalid";
}
function __rxNormalizeTrigger(value,fallback){
  const trigger=String(value || "").trim();
  return trigger==="visible" || trigger==="interaction" || trigger==="idle" || trigger==="immediate" || trigger==="manual" || trigger==="page-load"
    ? trigger
    : fallback;
}
function __rxActivateTarget(target){
  const activate=globalThis.__RESUX_ACTIVATE_DEFERRED_TARGET__;
  return typeof activate==="function" ? Promise.resolve(activate(target)) : Promise.resolve(false);
}
async function __rxActivateManual(targetOrSelector){
  const target=typeof targetOrSelector==="string" ? document.querySelector(targetOrSelector) : targetOrSelector;
  if(!target) return false;
  await __rxLoad();
  const activated=await __rxActivateTarget(target);
  __rxCleanup();
  return activated;
}
globalThis.__RESUX_ACTIVATE_DEFERRED__=__rxActivateManual;
__rxCleanups.push(()=>{
  if(globalThis.__RESUX_ACTIVATE_DEFERRED__===__rxActivateManual){
    delete globalThis.__RESUX_ACTIVATE_DEFERRED__;
  }
});
function __rxInteractionPath(boundary,eventTarget){
  const path=[];
  let node=eventTarget && eventTarget.nodeType===1 ? eventTarget : boundary;
  while(node && node!==boundary){
    const parent=node.parentElement;
    if(!parent) return [];
    const index=Array.prototype.indexOf.call(parent.children,node);
    if(index<0) return [];
    path.push(index);
    node=parent;
  }
  return node===boundary ? path.reverse() : [];
}
function __rxCaptureInteraction(boundary,event){
  if(!event) return null;
  if(event.type==="click" && event.cancelable){
    event.preventDefault();
    event.stopImmediatePropagation();
  }else if(event.type==="focusin" || event.type==="keydown"){
    event.stopPropagation();
  }
  return {event,path:__rxInteractionPath(boundary,event.target)};
}
function __rxResolveInteractionTarget(boundary,interaction){
  let node=boundary;
  for(const index of interaction.path){
    const child=node.children && node.children[index];
    if(!child) return boundary;
    node=child;
  }
  return node;
}
function __rxReplayInteraction(boundary,interaction){
  if(!interaction) return;
  const replayTarget=__rxResolveInteractionTarget(boundary,interaction);
  if(!replayTarget || !replayTarget.isConnected) return;
  if(interaction.event.type==="click" && typeof replayTarget.click==="function"){
    replayTarget.click();
    return;
  }
  if(
    interaction.event.type==="focusin"
    && typeof replayTarget.focus==="function"
    && document.activeElement!==replayTarget
  ){
    replayTarget.focus();
    return;
  }
  // A synthetic keydown has no default action: press the control instead.
  if(
    interaction.event.type==="keydown"
    && (interaction.event.key==="Enter" || interaction.event.key===" ")
    && typeof replayTarget.click==="function"
    && replayTarget.matches("button,a,summary,[role=button]")
  ){
    replayTarget.click();
    return;
  }
  let replay;
  try{
    replay=new interaction.event.constructor(interaction.event.type,interaction.event);
  }catch{
    replay=new Event(interaction.event.type,{
      bubbles:interaction.event.bubbles,
      cancelable:interaction.event.cancelable,
      composed:interaction.event.composed
    });
  }
  replayTarget.dispatchEvent(replay);
}
function __rxFindInteractionBoundary(start){
  let current=start && start.nodeType===1 ? start : start && start.parentElement;
  while(current){
    if(
      current.hasAttribute
      && current.hasAttribute("data-rx-vue-island")
      && __rxNormalizeTrigger(current.getAttribute("data-rx-vue-trigger"),"immediate")==="interaction"
    ){
      return current;
    }
    if(current.matches && current.matches("[data-resux-enhancement], [use-client-enhancement]")){
      const trigger=__rxNormalizeTrigger(
        current.getAttribute("data-resux-trigger") || current.getAttribute("data-trigger") || current.getAttribute("trigger"),
        "visible"
      );
      if(trigger==="interaction") return current;
    }
    current=current.parentElement;
  }
  return null;
}
function __rxScheduleTarget(target,trigger){
  if(!target || trigger==="manual") return;
  let disposed=false;
  let activating=false;
  let interactions=[];
  let cancel=()=>{};
  let earlyCancel=()=>{};
  const setCancel=(next)=>{
    cancel();
    cancel=typeof next==="function" ? next : ()=>{};
  };
  const fire=(interaction)=>{
    if(interaction) interactions.push(interaction);
    if(disposed || !__rxActive || !target.isConnected || activating) return;
    activating=true;
    if(!interaction) setCancel();
    let bound=0;
    void Promise.race([
      __rxLoad().then(()=>__rxActivateTarget(target)),
      new Promise((resolve)=>{ bound=window.setTimeout(resolve,5000); })
    ])
      .then(()=>{
        window.clearTimeout(bound);
        earlyCancel();
        earlyCancel=()=>{};
        const queuedInteractions=interactions;
        interactions=[];
        setCancel();
        for(const queuedInteraction of queuedInteractions){
          __rxReplayInteraction(target,queuedInteraction);
        }
        __rxCleanup();
      })
      .catch(()=>{
        activating=false;
        interactions=[];
        earlyCancel();
        window.clearTimeout(bound);
        if(disposed || !__rxActive || !target.isConnected) return;
        const retryId=window.setTimeout(()=>{
          if(!disposed && __rxActive && target.isConnected) arm();
        },250);
        setCancel(()=>window.clearTimeout(retryId));
      });
  };
  const scheduleTimeout=(delay=0)=>{
    const id=window.setTimeout(()=>fire(),delay);
    setCancel(()=>window.clearTimeout(id));
  };
  const arm=()=>{
    if(disposed || !__rxActive || !target.isConnected) return;
    if(trigger==="immediate"){
      scheduleTimeout();
      return;
    }
    if(trigger!=="interaction"){
      const earlyEvents=["keydown","focusin","pointerdown"];
      const onEarly=(event)=>{ fire(__rxCaptureInteraction(target,event)); };
      for(const eventName of earlyEvents) target.addEventListener(eventName,onEarly,true);
      earlyCancel=()=>{ for(const eventName of earlyEvents) target.removeEventListener(eventName,onEarly,true); };
    }
    if(trigger==="page-load"){
      if(document.readyState==="complete"){
        scheduleTimeout();
        return;
      }
      const onLoad=()=>fire();
      window.addEventListener("load",onLoad,{once:true});
      setCancel(()=>window.removeEventListener("load",onLoad));
      return;
    }
    if(trigger==="idle"){
      if(typeof window.requestIdleCallback==="function"){
        const id=window.requestIdleCallback(()=>fire());
        setCancel(()=>window.cancelIdleCallback && window.cancelIdleCallback(id));
      }else{
        scheduleTimeout(32);
      }
      return;
    }
    if(trigger==="interaction"){
      const events=["click","focusin","keydown"];
      const onInteraction=(event)=>{
        fire(__rxCaptureInteraction(target,event));
      };
      for(const eventName of events){
        target.addEventListener(eventName,onInteraction,{capture:true});
      }
      setCancel(()=>{
        for(const eventName of events){
          target.removeEventListener(eventName,onInteraction,true);
        }
      });
      return;
    }
    if(trigger==="visible"){
      if(typeof IntersectionObserver!=="function"){
        scheduleTimeout();
        return;
      }
      const observer=new IntersectionObserver((entries)=>{
        if(entries.some((entry)=>entry.isIntersecting)){
          observer.disconnect();
          fire();
        }
      });
      observer.observe(target);
      setCancel(()=>observer.disconnect());
    }
  };
  arm();
  __rxCleanups.push(()=>{
    disposed=true;
    earlyCancel();
    cancel();
  });
}
function __rxScheduleDeferredTargets(){
  if(__rxDeferEnhancements){
    for(const target of document.querySelectorAll("[data-resux-enhancement], [use-client-enhancement]")){
      const trigger=__rxNormalizeTrigger(
        target.getAttribute("data-resux-trigger") || target.getAttribute("data-trigger") || target.getAttribute("trigger"),
        "visible"
      );
      __rxScheduleTarget(target,trigger);
    }
  }
  if(__rxDeferVueIslands){
    for(const target of document.querySelectorAll("[data-rx-vue-island]")){
      const trigger=__rxNormalizeTrigger(target.getAttribute("data-rx-vue-trigger"),"immediate");
      __rxScheduleTarget(target,trigger);
    }
  }
}
for(const name of __rxEvents){
  const listener=(event)=>{
    if(!__rxActive) return;
    if(
      (name==="click" || name==="focusin" || name==="keydown")
      && __rxFindInteractionBoundary(event.target)
    ) return;
    const target=__rxFindTarget(event.target,"data-rx-on-"+name);
    const link=name==="click"&&event.target&&event.target.closest?event.target.closest("a[href]"):null;
    const holdLink=Boolean(target&&link&&!event.defaultPrevented&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&link.origin===location.origin&&!link.target&&!link.hasAttribute("download"));
    if(!target&&!holdLink) return;
    const mods=target?__rxMods(target,name):[];
    if(target&&!__rxMatches(event,mods,name,target)) return;
    if((name==="submit"||mods.includes("prevent")||holdLink)&&!mods.includes("passive")&&event.cancelable){
      event.preventDefault();
      if(holdLink){
        event.__resuxNavigationBlocked=true;
        event.__rxHref=link.href;
        event.__rxFrom=location.href;
        const nativePrevent=event.preventDefault;
        event.preventDefault=function(){event.__rxCancelled=true;return nativePrevent.call(this)};
        __rxHeldClick=event;
        setTimeout(function(){if(__rxHeldClick===event)__rxReleaseHeldClick()},5000);
      }
    }
    if(mods.includes("stop")) event.stopPropagation();
    void __rxLoad().then(()=>{
      __rxCleanup();
      const handleClick=globalThis.__RESUX_HANDLE_CLICK__;
      if(holdLink) __rxHeldClick=null;
      if(holdLink&&!event.__rxReleased&&!event.__rxCancelled&&location.href===event.__rxFrom){
        return typeof handleClick==="function" ? handleClick(event) : location.assign(event.__rxHref);
      }
      const dispatch=globalThis.__RESUX_DISPATCH_RESUMED_EVENT__;
      return typeof dispatch==="function" ? dispatch(name,event) : undefined;
    }).catch((error)=>{__rxReportFailure(error);});
  };
  const useCapture=__rxCapture(name);
  document.addEventListener(name,listener,useCapture);
  __rxCleanups.push(()=>document.removeEventListener(name,listener,useCapture));
}
// A lazy managed image needs the runtime, but not with the document: watch each one and load when the first approaches.
function __rxScheduleLazyMedia(){
  const media=document.querySelectorAll("[data-rx-lazy-image],[data-rx-lazy-video]");
  if(!media.length) return;
  const load=()=>{void __rxLoad().then(__rxCleanup).catch((error)=>{__rxReportFailure(error);});};
  // No observer, or one that refuses these options: the runtime comes now rather than leave a hole in the page.
  if(typeof IntersectionObserver!=="function"){load();return;}
  for(const node of media){
    const threshold=Number(node.getAttribute("data-rx-lazy-threshold"))||0;
    try{
      const observer=new IntersectionObserver((entries)=>{
        if(!entries.some((entry)=>entry.isIntersecting)) return;
        observer.disconnect();
        load();
      },{rootMargin:node.getAttribute("data-rx-lazy-root-margin")||"200px",threshold});
      observer.observe(node);
      __rxCleanups.push(()=>observer.disconnect());
    }catch(error){load();return;}
  }
}
__rxScheduleLazyMedia();
__rxScheduleDeferredTargets();
function __rxResumeAtLoad(){
  const marked=typeof document.querySelector==="function"?document.querySelector('[data-rx-resume-at-load="true"]'):null;
  if(!marked||!marked.hasAttribute("data-rx-page"))return;
  const boot=()=>void __rxLoad().then(()=>{
    const resume=globalThis.__RESUX_RESUME_PAGE_SCOPES__;
    if(typeof resume==="function")return resume();
  }).then(__rxCleanup).catch((error)=>{__rxReportFailure(error);});
  if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",boot,{once:true});}else{boot();}
}
__rxResumeAtLoad();
`;
  const deferred = options.deferEnhancements === true || options.deferVueIslands === true;
  return deferred ? source : withoutDeferredTargetCode(source);
}

// Deferred enhancement and Vue island scheduling (visible, idle, interaction and manual triggers, interaction
// replay) is only needed on pages that have such targets. Pages without them skip about 7 KiB of critical-path
// JavaScript. The pieces are cut out by their stable boundaries, so the full bootstrap above stays the single source.
function withoutDeferredTargetCode(source: string): string {
  const cut = (text: string, from: string, to: string): string => {
    const start = text.indexOf(from);
    const end = text.indexOf(to, start);
    if (start < 0 || end < 0) throw new Error(`Resume bootstrap section ${from} not found.`);
    return text.slice(0, start) + text.slice(end);
  };
  let plain = cut(source, "const __rxDeferEnhancements=", "const __rxCleanups=[];");
  plain = cut(plain, "function __rxNormalizeTrigger(", "for(const name of __rxEvents){");
  plain = cut(
    plain,
    '    if(\n      (name==="click" || name==="focusin" || name==="keydown")',
    "    const target=__rxFindTarget(event.target",
  );
  return plain.replace("__rxScheduleDeferredTargets();\n", "");
}

/** Id of the JSON data block that carries the parameters of the static resume bootstrap. */
export const RESUX_RESUME_BOOT_DATA_ID = "__rxb";
/** Id of the JSON data block that carries the page payload (read into `globalThis.__RESUX__`). */
export const RESUX_PAYLOAD_DATA_ID = "__rx_payload";

export interface ResuxResumeBootData {
  /** Event names the bootstrap listens for. */
  e: string[];
  /** Runtime module URL. */
  r: string;
  /** Page has deferred enhancement targets. */
  d: boolean;
  /** Page has deferred Vue island targets. */
  v: boolean;
}

/**
 * Validates and normalizes the per-page parameters of the resume bootstrap, with the same limits as
 * getResumeBootstrapSource(). The result is written to a JSON data block, not into script code.
 */
/**
 * How long an eager page holds a same-origin link click while its runtime is still arriving. Short on purpose: it is
 * the tail of a module download that has already started, so a real connection finishes well inside it, and a runtime
 * that never arrives costs a click this long rather than trapping it.
 */
const EAGER_LINK_HOLD_MS = 3000;

/**
 * The hold an eager page puts on a same-origin link click that lands before its runtime registers.
 *
 * The runtime of an eager page is a module, and a module is fetched and evaluated only after the document is parsed: on
 * a slow connection the page looks ready for most of its load with nothing listening. A click there was the browser's
 * own navigation, so the page a visitor asked for arrived as a full document load - the one outcome a resumable
 * framework exists to avoid, and the case that matters most, because a visitor on a slow connection is the one who
 * clicks early. An interaction page already blocks that click synchronously in its bootstrap and hands it to the
 * runtime; an eager page has no bootstrap, so the block travels with the failure watch it already carries, which costs
 * no extra script element and no extra request.
 *
 * The click is handed over through the same __RESUX_HANDLE_CLICK__ the bootstrap uses, and marked with the same
 * __resuxNavigationBlocked, so the runtime reads it as its own block rather than as a handler cancelling. It is
 * released when the runtime registers, and released to the browser at once when the page is marked failed, so a
 * runtime that never loads cannot leave a click waiting.
 *
 * It carries the same two guards as the interaction bootstrap's hold, for the same reasons and because this is where a
 * held click waits longest: a click another listener cancels after the block is not navigated, and neither is one whose
 * page has moved on under a same-document navigation. A click a capture listener cancelled before this listener saw it
 * is not held at all.
 */
const EAGER_LINK_HOLD_SOURCE = ';(function(){var held=null;'
  + 'function release(){var event=held;if(!event)return;held=null;'
  + 'if(event.__rxCancelled||location.href!==event.__rxFrom)return;'
  + 'var handle=globalThis.__RESUX_HANDLE_CLICK__;'
  + 'if(document.documentElement.dataset.rxResume==="resumed"&&typeof handle==="function"){handle(event);return}'
  + 'location.assign(event.__rxHref);}'
  + 'addEventListener("click",function(event){'
  + 'if(held||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;'
  + 'if(document.documentElement.dataset.rxResume==="resumed")return;'
  + 'var link=event.target&&event.target.closest?event.target.closest("a[href]"):null;'
  + 'if(!link||link.origin!==location.origin||link.hasAttribute("target")||link.hasAttribute("download"))return;'
  + 'event.preventDefault();event.__resuxNavigationBlocked=true;event.__rxHref=link.href;event.__rxFrom=location.href;'
  + 'var nativePrevent=event.preventDefault;'
  + 'event.preventDefault=function(){event.__rxCancelled=true;return nativePrevent.call(this)};'
  + 'held=event;'
  + 'var started=Date.now();'
  + 'var tick=setInterval(function(){'
  + 'var state=document.documentElement.dataset.rxResume;'
  + 'if(state==="resumed"){clearInterval(tick);release()}'
  + `else if(state==="failed"||Date.now()-started>${EAGER_LINK_HOLD_MS}){clearInterval(tick);release()}`
  + '},50);'
  + '},true);})();';

/**
 * The script an eager page runs before its runtime module: it marks the page pending and catches the module failing to
 * load at all - a 404 on the hashed entry, a CSP block, a CDN rule that rewrote the URL - which an eager page has no
 * bootstrap to see. A classic script, not a module: it has to be listening before the module tag's fetch starts, and
 * module scripts are deferred until the document is parsed.
 *
 * It is inert on a page that loads: the listener reads the event target, does nothing for anything that is not a
 * script, and the runtime replaces the marker with `resumed` when it registers.
 */
export function getResumeFailureWatchSource(): string {
  return 'document.documentElement.dataset.rxResume="pending";'
    + 'addEventListener("error",function(event){var target=event.target;'
    + 'if(!target||target.tagName!=="SCRIPT")return;'
    + 'document.documentElement.dataset.rxResume="failed";'
    + 'console.warn("[resux] the client runtime did not start: its script failed to load (404, CSP, rewritten URL).")'
    + '},true);'
    + EAGER_LINK_HOLD_SOURCE;
}

export function getResumeBootstrapData(options: ResuxResumeBootstrapOptions): ResuxResumeBootData {
  const { eventNames, runtimeSrc } = normalizeResumeBootstrapOptions(options);
  return {
    e: eventNames,
    r: runtimeSrc,
    d: options.deferEnhancements === true,
    v: options.deferVueIslands === true,
  };
}

const STATIC_BOOTSTRAP_PREFIX =
  `const __rxBoot=JSON.parse(document.getElementById("${RESUX_RESUME_BOOT_DATA_ID}").textContent);\n`;

/**
 * The resume bootstrap with no per-page text in it: event names, runtime URL and the deferred flags are read from a
 * JSON data block, so a build emits a small fixed set of texts rather than one per page - one per combination of
 * deferred targets, resumeAtLoad, and whether the document carries a lazy media node. Each one's sha256 can be listed
 * in `script-src`, so a strict Content-Security-Policy needs neither `'unsafe-inline'` nor a per-request nonce. The
 * body is the same code as getResumeBootstrapSource().
 * `hasLazyMedia` defaults to true, which is the media-bearing text, and the direction is deliberate: the two mistakes
 * are not the same size. A page whose document carries a lazy media node and receives the text without the scheduler can
 * never fetch the runtime, so its image never loads and the page is dead; a page with no such node that receives the
 * scheduler pays 1,063 bytes for a function that returns immediately. A default should fail toward the cheap mistake.
 * The parameter stays optional because this function is public API and a patch release must not turn a two-argument call
 * into a compile error; every caller inside the framework passes the value it computed from the page it is rendering.
 */
export function getStaticResumeBootstrapSource(deferred: boolean, resumeAtLoad = false, hasLazyMedia = true): string {
  const legacy = getResumeBootstrapSource({ eventNames: [], deferEnhancements: deferred, deferVueIslands: false });
  const swap = (text: string, from: string, to: string): string => {
    if (!text.includes(from)) throw new Error(`Resume bootstrap line ${from} not found.`);
    return text.replace(from, to);
  };
  let source = swap(legacy, "const __rxEvents=[];", "const __rxEvents=__rxBoot.e;");
  source = swap(source, 'const __rxRuntime="/__resux/runtime-client.mjs";', "const __rxRuntime=__rxBoot.r;");
  if (deferred) {
    source = swap(source, "const __rxDeferEnhancements=true;", "const __rxDeferEnhancements=__rxBoot.d;");
    source = swap(source, "const __rxDeferVueIslands=false;", "const __rxDeferVueIslands=__rxBoot.v;");
  }
  if (!resumeAtLoad) {
    source = withLegacyResumeAtLoadLine(source);
  }
  if (!hasLazyMedia) {
    source = withoutLazyMediaScheduler(source);
  }
  return STATIC_BOOTSTRAP_PREFIX + source;
}

/**
 * The bootstrap without the lazy-media scheduler, for a page whose own HTML carries no lazy media node.
 *
 * The scheduler exists so a page whose only client work is a lazy image does not fetch the runtime with the document.
 * A page with no such node pays 1,063 bytes for a function whose first act is an early return, so it is emitted only
 * where it can fire. This is a build-time decision on the rendered document, not a runtime one: the bytes are gone.
 */
function withoutLazyMediaScheduler(source: string): string {
  const call = "__rxScheduleLazyMedia();";
  const start = source.indexOf("// A lazy managed image needs the runtime");
  const end = start === -1 ? -1 : source.indexOf(call, start);
  if (start === -1 || end === -1) {
    throw new Error("Resume bootstrap lazy media block not found.");
  }
  return source.slice(0, start) + source.slice(end + call.length + 1);
}

/**
 * A page that does not set `resumeAtLoad` keeps the bootstrap text it had before this release, byte for byte: the
 * same block, still waiting for the `load` event. That matters twice, because a strict Content-Security-Policy pins
 * the script by hash and "no cost unless you ask for it" has to be true of the bytes too. Only a page that carries
 * the marker gets the `DOMContentLoaded` version.
 */
function withLegacyResumeAtLoadLine(source: string): string {
  const gated = 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",boot,{once:true});}else{boot();}';
  const legacy = 'document.readyState==="complete"?boot():window.addEventListener("load",boot,{once:true});';
  if (!source.includes(gated)) throw new Error("Resume bootstrap line for DOMContentLoaded not found.");
  return source.replace(gated, legacy);
}


// Client runtime source, part 5 of 9. Concatenated by getClientRuntimeSource() in ../index.ts.
export const clientRuntimePart05 = String.raw`

// The player's stylesheet is not in the built-in style block. A page that renders a video carries it inline in the
// head; a page reached by a client-side navigation gets it from the route payload, the same place the island
// stylesheets come from. It is injected before the new content is swapped in, so no frame can paint the player
// without its rules.
function ensureRouteVideoStyles(css,html){
  if(!css||typeof document==="undefined")return;
  const incoming=typeof html==="string"&&html.indexOf('data-rx-video-shell="true"')!==-1;
  if(!incoming&&!document.querySelector('[data-rx-video-shell="true"]'))return;
  if(document.querySelector('style[data-rx-video-css="true"]'))return;
  const style=document.createElement("style");
  style.setAttribute("data-rx-video-css","true");
  const nonceHost=document.querySelector("style[nonce]");
  const nonce=nonceHost?nonceHost.getAttribute("nonce"):"";
  if(nonce)style.setAttribute("nonce",nonce);
  style.textContent=css;
  document.head.appendChild(style);
}
function dispatchManagedEvent(target, name, detail = {}) {
  if (!target || typeof target.dispatchEvent !== "function") {
    return;
  }
  const view = target.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
  const CustomEventCtor = view && typeof view.CustomEvent === "function"
    ? view.CustomEvent
    : null;
  if (!CustomEventCtor) {
    return;
  }
  target.dispatchEvent(new CustomEventCtor(name, { bubbles: true, detail }));
}

function dispatchPageReadyEvent(root) {
  const target = root && typeof root.dispatchEvent === "function" ? root : document;
  dispatchManagedEvent(target, "resux:page-ready", { root });
  dispatchManagedEvent(target, "resux:page:finish", { root });
}

function createAsyncDataResource(value, pending = false, error = null) {
  const data = ref(value);
  let completion = Promise.resolve();
  const resource = {
    data,
    value: data,
    pending: ref(pending),
    error: ref(error),
    then(onfulfilled, onrejected) {
      return completion.then(() => {
        const resolved = {
          data: resource.data,
          value: resource.value,
          pending: resource.pending,
          error: resource.error
        };
        return onfulfilled ? onfulfilled(resolved) : resolved;
      }, onrejected);
    },
    setCompletion(nextCompletion) {
      completion = nextCompletion;
    }
  };

  return resource;
}

async function settleAsyncDataResource(resource, handler, key, signal) {
  try {
    const value = await handler({ signal });
    assertJsonSerializable(value, 'useAsyncData("' + key + '")');
    resource.data.value = value;
    resource.error.value = null;
  } catch (error) {
    resource.data.value = undefined;
    resource.error.value = normalizeAsyncDataError(error);
  } finally {
    resource.pending.value = false;
  }
}

function serializeAsyncData(refs) {
  const output = Object.create(null);
  for (const [key, ref] of Object.entries(refs)) {
    output[key] = {
      value: ref.data.value === undefined ? null : ref.data.value,
      pending: ref.pending.value,
      error: ref.error.value
    };
  }
  return output;
}

let dataLoadingDepth=0;
let navigationLoadingActive=false;

function readLoadingIndicatorEnabled(){
  const config=globalThis.__RESUX__?.config?.public?.router??globalThis.__RESUX__?.config?.router??{};
  return config?.loadingIndicator!==false;
}
// A navigation and a data request can overlap, so the mark is derived from both: it stays on until neither is
// running, and whichever finishes first cannot clear it for the other.
function loadingActive(){return navigationLoadingActive||dataLoadingDepth>0}
// A request that finishes in 50ms must not paint a bar for two frames and restart its animation, and a bar that did
// appear must not vanish before the eye registers it. So the default bar waits before it appears and then stays for a
// minimum time. Both are timeouts on the attribute alone: no element, no interval, nothing to poll.
const loadingShowDelay=120,loadingMinVisible=300;
let loadingShowTimer=0,loadingHideTimer=0,loadingMarkedAt=0,loadingMarked=false;
function paintLoadingMark(on){
  const root=document.getElementById("__resux");
  if(!root)return;
  if(on){root.setAttribute("aria-busy","true");root.setAttribute("data-route-transition","loading")}
  else{root.removeAttribute("aria-busy");root.removeAttribute("data-route-transition")}
}
function clearLoadingTimers(){
  if(loadingShowTimer){clearTimeout(loadingShowTimer);loadingShowTimer=0}
  if(loadingHideTimer){clearTimeout(loadingHideTimer);loadingHideTimer=0}
}
function updateLoadingMark(){
  // A project that ships its own element already governs its own timing with data-throttle, and that element is the
  // bar on screen, so the attribute follows it immediately instead of being delayed a second time.
  const elementOwned=!!(routeTransitionIndicator&&routeTransitionIndicator.isConnected);
  if(loadingActive()){
    if(loadingHideTimer){clearTimeout(loadingHideTimer);loadingHideTimer=0}
    if(loadingMarked)return;
    if(elementOwned){loadingMarked=true;loadingMarkedAt=Date.now();paintLoadingMark(true);return}
    if(loadingShowTimer)return;
    loadingShowTimer=setTimeout(()=>{
      loadingShowTimer=0;
      if(!loadingActive())return;
      loadingMarked=true;loadingMarkedAt=Date.now();paintLoadingMark(true);
    },loadingShowDelay);
    return;
  }
  if(loadingShowTimer){clearTimeout(loadingShowTimer);loadingShowTimer=0}
  if(!loadingMarked)return;
  if(elementOwned){loadingMarked=false;paintLoadingMark(false);return}
  if(loadingHideTimer)return;
  const remaining=Math.max(0,loadingMinVisible-(Date.now()-loadingMarkedAt));
  loadingHideTimer=setTimeout(()=>{
    loadingHideTimer=0;
    if(loadingActive())return;
    loadingMarked=false;paintLoadingMark(false);
  },remaining);
}
// Every client $fetch runs inside this counter, so nested requests share one mark and a slow fetch stops looking
// like a frozen page.
function beginDataLoading(){
  if(!readLoadingIndicatorEnabled())return ()=>{};
  dataLoadingDepth++;
  if(dataLoadingDepth===1)setRouteTransition("fetching",{dataLoading:true});
  return ()=>{
    if(dataLoadingDepth>0)dataLoadingDepth--;
    if(dataLoadingDepth===0&&!navigationLoadingActive)setRouteTransition("idle",{dataLoading:true});
  };
}
function setRouteTransition(state,options={}){
  // A project can turn the indicator off: nothing is marked and nothing is created, so a page that ships its own
  // progress UI pays nothing for this one.
  if(!readLoadingIndicatorEnabled()){navigationLoadingActive=false;clearLoadingTimers();loadingMarked=false;paintLoadingMark(false);return}
  // A data request shares the attribute but not the navigation flag, or it would keep the router's mark alive after
  // the router settled.
  const fromData=options?.dataLoading===true;
  if(!fromData)navigationLoadingActive=state==="start"||state==="fetching"||state==="swapping";
  if(state==="start"||(state==="fetching"&&!routeTransitionStartedAt))routeTransitionStartedAt=Date.now();
  // The default indicator is this attribute plus the built-in CSS: no element, no interval, the browser owns the
  // animation. A project that ships its own [data-rx-loading-indicator] gets the determinate bar and the aria-live
  // announcement instead; the runtime adopts that element and never creates one.
  adoptRouteTransitionIndicator();
  updateLoadingMark();
  const loader=routeTransitionIndicator;
  // A request still running after the router settled is still a page that is loading, so the bar stays in its
  // fetching state rather than dropping to idle for the length of the request.
  const settled=state==="idle"||state==="complete"||state==="error";
  const uiState=settled&&dataLoadingDepth>0?"fetching":state;
  const uiActive=uiState==="start"||uiState==="fetching"||uiState==="swapping";
  if(loader){
    const config=readRouteTransitionConfig(loader);
    if(routeTransitionHideTimer){clearTimeout(routeTransitionHideTimer);routeTransitionHideTimer=0}
    const progress=transitionProgress(uiState,options.progress,config.duration),message=options.message??transitionMessage(uiState);
    updateRouteTransitionUi(loader,uiState,progress,message);
    if(uiActive){showRouteTransition(loader,config.throttle,false);startRouteTransitionProgressTimer(loader,config.duration)}
    else{
      stopRouteTransitionProgressTimer();
      const delay=state==="complete"?160:state==="error"?640:0;
      routeTransitionHideTimer=setTimeout(()=>hideRouteTransition(loader),delay);
    }
  }
  if(!uiActive)routeTransitionStartedAt=0;
  dispatchRouteTransition(state,fromData?{}:options);
}
function adoptRouteTransitionIndicator(){
  if(!readLoadingIndicatorEnabled())return null;
  if(routeTransitionIndicator?.isConnected)return routeTransitionIndicator;
  const existing=document.querySelector("[data-rx-loading-indicator]");
  if(!existing)return routeTransitionIndicator=null;
  // Marking the document root lets the built-in CSS stand down, so an adopted element is the only bar on screen.
  document.documentElement?.setAttribute?.("data-rx-loading-element","");
  return routeTransitionIndicator=existing;
}
function readRouteTransitionConfig(loader){return{duration:readPositiveInt(loader?.dataset?.duration,2000,1),throttle:readPositiveInt(loader?.dataset?.throttle,200,0)}}
function readPositiveInt(value,fallback,min){const n=Number.parseInt(String(value??""),10);return Number.isFinite(n)?Math.max(min,n):fallback}
function showRouteTransition(loader,throttle,force){
  if(!loader||routeTransitionShowTimer&&!force)return;
  if(routeTransitionShowTimer){clearTimeout(routeTransitionShowTimer);routeTransitionShowTimer=0}
  if(force||throttle<=0||routeTransitionVisible){loader.hidden=false;routeTransitionVisible=true;return}
  routeTransitionShowTimer=setTimeout(()=>{loader.hidden=false;routeTransitionVisible=true;routeTransitionShowTimer=0},throttle);
}
function hideRouteTransition(loader){
  if(!loader)return;stopRouteTransitionProgressTimer();
  if(routeTransitionShowTimer){clearTimeout(routeTransitionShowTimer);routeTransitionShowTimer=0}
  loader.hidden=true;routeTransitionVisible=false;updateRouteTransitionUi(loader,"idle",0,"Idle");
}
function startRouteTransitionProgressTimer(loader,duration){
  if(routeTransitionProgressTimer)clearInterval(routeTransitionProgressTimer);
  routeTransitionProgressTimer=setInterval(()=>{
    if(!loader||loader.hidden)return;
    const state=loader.dataset?.state??"idle";
    if(state==="idle"||state==="complete"||state==="error")return;
    updateRouteTransitionUi(loader,state,transitionProgress(state,undefined,duration),transitionMessage(state));
  },120);
}
function stopRouteTransitionProgressTimer(){if(routeTransitionProgressTimer){clearInterval(routeTransitionProgressTimer);routeTransitionProgressTimer=0}}
function updateRouteTransitionUi(loader,state,progress,message){
  if(!loader)return;
  loader.dataset.state=state;loader.style.setProperty("--resux-progress",progress+"%");
  loader.style.setProperty("--resux-progress-scale", String(progress / 100));
  loader.setAttribute("aria-busy",state==="idle"||state==="complete"||state==="error"?"false":"true");
  const bar=loader.querySelector("[role='progressbar']");
  if(bar){bar.setAttribute("aria-valuenow",String(progress));bar.setAttribute("aria-valuetext",message)}
}
function transitionProgress(state,explicitProgress,duration=2000){
  if(typeof explicitProgress==="number")return clampProgress(explicitProgress);
  if(state==="idle")return 0;
  if(state==="complete"||state==="error")return 100;
  const estimated=defaultEstimatedProgress(duration,Math.max(0,Date.now()-routeTransitionStartedAt));
  if(state==="start")return Math.max(8,Math.min(32,estimated));
  if(state==="fetching")return Math.max(18,Math.min(88,estimated));
  return Math.max(72,Math.min(97,estimated));
}
function defaultEstimatedProgress(duration,elapsed){return clampProgress((2/Math.PI*100)*Math.atan((elapsed/Math.max(1,duration))*2))}
function clampProgress(value){return Math.max(0,Math.min(100,Math.round(value)))}
function transitionMessage(state){
  if(state==="start"||state==="fetching"||state==="swapping")return "Loading";
  if(state==="complete")return "Done";
  if(state==="error")return "Failed";
  return "Ready";
}
function dispatchRouteTransition(state,detail={}){
  if(typeof window==="undefined"||typeof window.CustomEvent!=="function")return;
  window.dispatchEvent(new window.CustomEvent("resux:route-transition",{detail:{state,path:detail.path,message:detail.message??transitionMessage(state),progress:transitionProgress(state,detail.progress)}}));
}

function isManagedMediaDebugEnabled(){
  if(typeof window==="undefined"||typeof location==="undefined")return false;
  const host=String(location.hostname||"").toLowerCase();
  if(host!=="localhost"&&host!=="127.0.0.1"&&host!=="::1")return false;
  if(window.__RESUX_MEDIA_DEBUG__===true)return true;
  try{return window.localStorage?.getItem("resux:media-debug")==="1"}catch{return false}
}
function logManagedMediaDebug(eventName,detail={}){if(isManagedMediaDebugEnabled()&&typeof console!=="undefined"&&typeof console.debug==="function")console.debug("[resux:media]",eventName,detail)}
function warnManagedMediaDebug(eventName,detail={}){if(isManagedMediaDebugEnabled()&&typeof console!=="undefined"&&typeof console.warn==="function")console.warn("[resux:media]",eventName,detail)}
// Decides what a click on a link means, with no side effects: the caller prevents the native navigation and performs
// the result. Splitting it this way is what lets the click listener block the browser synchronously and still let a
// click handler run first.
function resolveNavigationClick(event){
  if((event.defaultPrevented&&!event.__resuxNavigationBlocked)||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return null;
  const anchor=event.target?.closest?.("a[href]");
  if(!anchor)return null;
  const actionTarget=event.target?.closest?.("[data-rx-on-click]");
  if(actionTarget&&readEventModifiers(actionTarget,"click").includes("prevent"))return null;
  const resolution=resolveSameOriginAnchorTarget(anchor),target=resolution.url;
  if(!target){logManagedMediaDebug("router-ignore",{reason:resolution.reason,href:anchor.getAttribute("href")||""});return null}
  if(isManagedMediaAssetPath(target.pathname)){
    if(shouldBlockManagedMediaLinkNavigation(anchor,event.target)){warnManagedMediaDebug("router-block-media-navigation",{href:target.href});return{blockOnly:true}}
    logManagedMediaDebug("router-ignore",{reason:"media-static-path",href:target.href});return null;
  }
  if(!isRouterManagedPagePath(target.pathname)){logManagedMediaDebug("router-ignore",{reason:"non-page-route",href:target.href});return null}
  if(shouldIgnoreNavigationTarget(event.target,anchor)){logManagedMediaDebug("router-ignore",{reason:"ignored-event-target",href:target.href});return null}
  const nextPath=target.pathname+target.search,currentPath=location.pathname+location.search;
  if(nextPath===currentPath){
    if(!target.hash||target.hash===location.hash)return{blockOnly:true};
    return null;
  }
  const vtAttr = anchor.getAttribute("data-view-transition") ?? anchor.getAttribute("view-transition");
  return{href:target.href,to:nextPath + target.hash,viewTransition: vtAttr !== null ? vtAttr !== "false" : undefined};
}

// Prevents the browser's own navigation and performs the one resolveNavigationClick decided on.
function performNavigationClick(event,resolution){
  if(!resolution)return false;
  event.preventDefault();
  if(resolution.blockOnly)return true;
  logManagedMediaDebug("router-navigation-start",{href:resolution.href,to:resolution.to});
  void navigateTo(resolution.to, { ...(resolution.viewTransition !== undefined ? { viewTransition: resolution.viewTransition } : {}) });
  return true;
}

// The listener's own path for a click with no handler on it: nothing has to run first, so decide and go.
function handleNavigationClick(event){
  return performNavigationClick(event,resolveNavigationClick(event));
}
function shouldIgnoreNavigationTarget(eventTarget,anchor){
  const ignored=eventTarget?.closest?.(ROUTER_IGNORED_EVENT_TARGET_SELECTOR);
  return !!ignored&&ignored!==anchor;
}
function isViewTransitionSupported(){return typeof document!=="undefined"&&typeof document.startViewTransition==="function"}
function prefersReducedMotion(){return typeof window!=="undefined"&&typeof window.matchMedia==="function"&&window.matchMedia("(prefers-reduced-motion: reduce)").matches===true}
function shouldPerformViewTransition(options,nextMeta,prevMeta,routerConfig){
  if(options?.viewTransition!==undefined)return Boolean(options.viewTransition);
  if(nextMeta?.viewTransition!==undefined)return Boolean(nextMeta.viewTransition);
  if(prevMeta?.viewTransition!==undefined)return Boolean(prevMeta.viewTransition);
  return Boolean(routerConfig?.viewTransition);
}
async function executeViewTransition(domSwapFn){
  if(!isViewTransitionSupported()||prefersReducedMotion()){await domSwapFn();return}
  let callbackRan=false,callbackRejected=false,callbackError=null;
  try{
    const transition=document.startViewTransition(async()=>{
      callbackRan=true;
      try{await domSwapFn()}catch(err){callbackRejected=true;callbackError=err;throw err}
    });
    if(transition&&typeof transition.updateCallbackDone?.catch==="function")transition.updateCallbackDone.catch(()=>{});
    await transition.finished;
  }catch{
    if(callbackRejected)throw callbackError;
    if(!callbackRan)await domSwapFn();
  }
}
function useViewTransition(){
  return{get isSupported(){return isViewTransitionSupported()},async start(updateCallback){await executeViewTransition(updateCallback)}};
}
function shouldBlockManagedMediaLinkNavigation(anchor,eventTarget){
  if(!anchor||!eventTarget||typeof location==="undefined"||anchor.getAttribute("data-rx-allow-media-navigation")==="true")return false;
  const media=eventTarget.closest?.(MEDIA_NAVIGATION_BLOCK_TARGET_SELECTOR);
  if(!media||media===anchor||!anchor.contains(media))return false;
  const target=resolveSameOriginAnchorTarget(anchor);
  return !!(target.url&&isManagedMediaAssetPath(target.url.pathname));
}
function resolveSameOriginAnchorTarget(anchor){
  if(!anchor||typeof location==="undefined")return{url:null,reason:"missing-anchor"};
  if(anchor.target||anchor.hasAttribute("target"))return{url:null,reason:"target-attr"};
  if(anchor.hasAttribute("download"))return{url:null,reason:"download-attr"};
  const href=String(anchor.getAttribute("href")||"").trim();
  if(!href)return{url:null,reason:"empty-href"};
  if(href==="#"||href.startsWith("#"))return{url:null,reason:"hash-only"};
  if(MEDIA_URL_SCHEME_RE.test(href))return{url:null,reason:"scheme"};
  // Same-origin is a comparison against the page's own location, so a host without one has no router target at all.
  // The catch below already swallows the ReferenceError this would throw, so this names the reason instead of leaving
  // it as "invalid-href", and it is what makes the reads past it (resolveNavigationClick, navigateTo) unreachable
  // rather than merely caught.
  if(typeof location==="undefined")return{url:null,reason:"no-location"};
  let target;
  try{target=new URL(href,location.href)}catch{return{url:null,reason:"invalid-href"}}
  return target.origin===location.origin?{url:target,reason:null}:{url:null,reason:"external-origin"};
}
function isManagedMediaAssetPath(pathname){
  const p=String(pathname||"").toLowerCase();
  return !!p&&(p.startsWith("/__resux/image")||p.startsWith("/__resux/video")||p.startsWith("/_resux/generated/images/")||p.startsWith("/_resux/generated/videos/")||p.startsWith("/media-test/videos/")||p.startsWith("/media-test/images/")||MEDIA_STATIC_EXTENSION_RE.test(p));
}

async function navigateTo(target,options={}){
  const nextUrl=new URL(target,location.href),routePath=normalizeRoutePayloadKey(nextUrl.pathname+nextUrl.search);
  if(!isRouterManagedPagePath(nextUrl.pathname)){location.assign(nextUrl.href);return}
  if(isManagedMediaAssetPath(nextUrl.pathname)){warnManagedMediaDebug("router-navigation-blocked-media-path",{routePath,href:nextUrl.href});return}
  const currentUrl=new URL(location.href),currentRoutePath=currentUrl.pathname+currentUrl.search;
  if(!options.force&&routePath===currentRoutePath&&nextUrl.hash===currentUrl.hash)return;
  logManagedMediaDebug("router-navigation-start",{routePath,hash:nextUrl.hash,replace:options.replace===true});
  const transitionToken=++routeTransitionToken;
  routeStyleNavigationController?.abort();
  const styleController=typeof AbortController==="function"?new AbortController():null;
  routeStyleNavigationController=styleController;
  let completed=false;
  abortPendingAsyncData();setRouteTransition("start",{path:routePath});
  try{
    setRouteTransition("fetching",{path:routePath});
    const result=await loadRoute(routePath,{reason:"navigation",force:options.force===true});
    if(!ensureRoutePayloadBuildCompatibility(result)||transitionToken!==routeTransitionToken)return;
    if(result.redirect){await navigateTo(result.redirect,{replace:true});return}
    const nextPayload=result.payload;
    if(!nextPayload)throw new Error("Route payload response is missing payload data.");
    await ensureClientPlugins(nextPayload);
    if(transitionToken!==routeTransitionToken)return;
    const previousPayload=globalThis.__RESUX__,middlewareResult=await runClientRouteMiddleware(nextPayload,previousPayload?.route??{path:"",params:{},query:{}});
    if(transitionToken!==routeTransitionToken)return;
    if(middlewareResult?.type==="redirect"){await navigateTo(middlewareResult.to,{replace:middlewareResult.replace??true,...(typeof middlewareResult.viewTransition==="boolean"?{viewTransition:middlewareResult.viewTransition}:{})});return}
    if(middlewareResult?.type==="abort"){void errorPage(createError({statusCode:typeof middlewareResult.statusCode==="number"?middlewareResult.statusCode:500,statusMessage:middlewareResult.statusMessage,message:middlewareResult.message}));return}
    const routeStylesReady=preloadRouteHeadStyles(result?.head,nextUrl.href,styleController?.signal),root=document.getElementById("__resux");
    if(!root)throw new Error("Missing Resux root for client navigation.");
    if(transitionToken!==routeTransitionToken)return;
    if(routeStylesReady){await routeStylesReady;if(transitionToken!==routeTransitionToken)return}
    history[options.replace?"replaceState":"pushState"]({__resux:true,path:routePath},"",nextUrl.href);
    await disposeClientEnhancements();setRouteTransition("swapping",{path:routePath});
    const preserveLayout=!didClientLocaleChange(previousPayload,nextPayload);
    let preserved;
    const serverGlobalState=Object.assign({},nextPayload?.globalState||{});
    const performSwap = () => {
      if(transitionToken!==routeTransitionToken)return;
      ensureRouteVideoStyles(nextPayload&&nextPayload.videoCss,result.html);
      preserved=replaceRouteHtml(root,result.html,preserveLayout);
      globalThis.__RESUX__=mergeClientGlobalState(mergePersistentLayoutPayload(previousPayload,nextPayload,preserved.scopeIds));
    };
    await runRouteViewTransitionSwap(options,nextPayload,previousPayload,performSwap);
    if(!preserved)return;
    getClientResuxApp(globalThis.__RESUX__.route);applyHead(result.head);animateRouteSwap(preserved.root);clearScopeCacheExcept(preserved.scopeIds);
    for(const [key,value] of Object.entries(globalThis.__RESUX__.globalState||{})){if(JSON.stringify(value)!==JSON.stringify(serverGlobalState[key]))queueGlobalStateRefresh(key)}
    void resumePendingAsyncData();mountManagedTeleports(document,{deferMissingTarget:true});initializeManagedRuntimeContent(document);
    if(!options.preserveScroll&&nextUrl.hash)document.getElementById(nextUrl.hash.slice(1))?.scrollIntoView();
    else if(!options.preserveScroll&&typeof scrollTo==="function")scrollTo(0,0);
    if(transitionToken===routeTransitionToken){setRouteTransition("complete",{path:routePath});completed=true}
  }catch(error){
    setRouteTransition("error",{path:routePath});dispatchManagedEvent(typeof document !== "undefined" ? document : null,"resux:navigation-error",{path:routePath,message:error instanceof Error?error.message:String(error)});
    // An HTTP error means the server would not render this page as a payload; a full load shows its error page.
    if(error?.s)location.assign(nextUrl.href);
  }finally{
    styleController?.abort();if(routeStyleNavigationController===styleController)routeStyleNavigationController=null;
    if(!completed&&transitionToken===routeTransitionToken)setRouteTransition("idle",{path:routePath});
  }
}
async function runRouteViewTransitionSwap(options,nextPayload,previousPayload,performSwap){
  const routerConfig=globalThis.__RESUX__?.config?.public?.router??globalThis.__RESUX__?.config?.router??{};
  const useTransition = shouldPerformViewTransition(options,nextPayload?.pageMeta??nextPayload?.meta,previousPayload?.pageMeta??previousPayload?.meta,routerConfig);
  if (useTransition) {
    await executeViewTransition(performSwap);
  } else {
    performSwap();
  }
}

function abortPendingAsyncData() {
  for (const controller of [...pendingAsyncDataControllers]) {
    if (controller && !controller.signal.aborted) {
      controller.abort();
    }
  }
  pendingAsyncDataControllers.clear();
}

const warnedNavigationTargets = new Set();

function describeNavigationTarget(target) {
  if (target && typeof target === "object") {
    const path = typeof target.path === "string" ? target.path : "";
    const keys = Object.keys(target).filter(function (key) { return target[key] !== undefined; });
    const shape = keys.length ? keys.join(", ") : "no keys";
    return path ? 'an object with path "' + path + '" (keys: ' + shape + ")" : "an object (keys: " + shape + ")";
  }
  return target === null ? "null" : "a " + typeof target;
}

function warnUnsupportedNavigationTarget(method, target) {
  const described = describeNavigationTarget(target);
  const key = method + "|" + described;
  if (warnedNavigationTargets.has(key)) return;
  warnedNavigationTargets.add(key);
  console.warn(
    "[resux] router." + method + "(...) received " + described + ", but Resux navigation takes a string URL, so the call did nothing and the page did not change. Call router." + method + '("/path") or router.' + method + '("/path?x=1#top") instead.'
  );
}

function createClientRouter() {
  return {
    push(to) {
      if (typeof to !== "string") {
        warnUnsupportedNavigationTarget("push", to);
        return;
      }
      return navigateTo(to);
    },
    replace(to) {
      if (typeof to !== "string") {
        warnUnsupportedNavigationTarget("replace", to);
        return;
      }
      return navigateTo(to, { replace: true });
    },
    back() {
      history.back();
    },
    forward() {
      history.forward();
    },
    go(delta) {
      history.go(delta);
    }
  };
}

const XHTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const MATHML_NAMESPACE = "http://www.w3.org/1998/Math/MathML";
const MANAGED_TELEPORT_SOURCE_PREFIX = "resux-teleport-source:";
const MANAGED_TELEPORT_END_MARKER = "resux-teleport-end";
const managedTeleportContent = new WeakMap();
const managedTeleportMountedSources = new Set();
const managedTeleportClaimedTargetStarts = new WeakSet();
const managedTeleportSourceMetadataCache = new WeakMap();
const managedTeleportSourceBindingKeys = new WeakMap();
const managedTeleportBindingSources = new Map();
const managedTeleportLiveTargets = new WeakMap();
const MANAGED_TELEPORT_TARGET_BRIDGE_KEY = "__RESUX_TELEPORT_TARGET_BRIDGE__";
const deferredManagedTeleportSources = new Set();
const deferredManagedTeleportPatches = new Map();
let managedTeleportPatchBatchDepth = 0;
let managedTeleportFlushRequested = false;

function isManagedTeleportCommentSource(source) {
  return source?.nodeType === 8
    && String(source.data || "").startsWith(MANAGED_TELEPORT_SOURCE_PREFIX);
}

function isManagedTeleportCommentEnd(source) {
  return source?.nodeType === 8
    && String(source.data || "") === MANAGED_TELEPORT_END_MARKER;
}

function isManagedTeleportElementSource(source) {
  return Boolean(source?.matches?.("[data-rx-teleport-source='true']"));
}

function decodeManagedTeleportSourceMetadata(source) {
  if (isManagedTeleportElementSource(source)) {
    return {
      to: source.getAttribute("data-rx-teleport-to") || "#teleports",
      toBinding: "",
      liveTargetToken: "",
      ssrKey: "",
      disabled: source.getAttribute("data-rx-teleport-disabled") === "true",
      defer: source.hasAttribute("data-rx-teleport-defer"),
      bindings: {},
      html: ""
    };
  }

  const cached = managedTeleportSourceMetadataCache.get(source);
  if (cached) return cached;
  let metadata = {
    to: "#teleports",
    toBinding: "",
    liveTargetToken: "",
    ssrKey: "",
    disabled: false,
    defer: false,
    bindings: {},
    html: ""
  };
  if (isManagedTeleportCommentSource(source)) {
    try {
      const encoded = String(source.data || "").slice(MANAGED_TELEPORT_SOURCE_PREFIX.length);
      const parsed = JSON.parse(decodeURIComponent(encoded));
      metadata = {
        to: normalizeClientTeleportTarget(parsed?.to),
        toBinding: typeof parsed?.toBinding === "string" ? parsed.toBinding : "",
        liveTargetToken: typeof parsed?.liveTargetToken === "string" ? parsed.liveTargetToken : "",
        ssrKey: typeof parsed?.ssrKey === "string" ? parsed.ssrKey : "",
        disabled: Boolean(parsed?.disabled),
        defer: Boolean(parsed?.defer),
        bindings: parsed?.bindings && typeof parsed.bindings === "object" ? parsed.bindings : {},
        html: typeof parsed?.html === "string" ? parsed.html : ""
      };
    } catch {
    }
  }
  managedTeleportSourceMetadataCache.set(source, metadata);
  return metadata;
}

function unregisterManagedTeleportSourceBindings(source) {
  const keys = managedTeleportSourceBindingKeys.get(source);
  if (!keys) return;
  for (const key of keys) {
    const sources = managedTeleportBindingSources.get(key);
    if (!sources) continue;
    sources.delete(source);
    if (sources.size === 0) {
      managedTeleportBindingSources.delete(key);
    }
  }
  managedTeleportSourceBindingKeys.delete(source);
}

function registerManagedTeleportSourceBindings(source) {
  if (!isManagedTeleportCommentSource(source)) return;
  unregisterManagedTeleportSourceBindings(source);
  const metadata = decodeManagedTeleportSourceMetadata(source);
  claimManagedTeleportPendingLiveTarget(source, metadata);
  const keys = new Set();
  for (const value of Object.values(metadata.bindings || {})) {
    const key = String(value || "");
    if (!key) continue;
    keys.add(key);
    let sources = managedTeleportBindingSources.get(key);
    if (!sources) {
      sources = new Set();
      managedTeleportBindingSources.set(key, sources);
    }
    sources.add(source);
  }
  managedTeleportSourceBindingKeys.set(source, keys);
}

function managedTeleportSourcesForBinding(key) {
  const sources = managedTeleportBindingSources.get(key);
  if (!sources) return [];
  const active = [];
  for (const source of [...sources]) {
    if (!source?.isConnected) {
      sources.delete(source);
      continue;
    }
    active.push(source);
  }
  if (sources.size === 0) {
    managedTeleportBindingSources.delete(key);
  }
  return active;
}

// Active links. The server marks <ResuxLink> while it writes the anchor; the router re-marks it
// here after a navigation that keeps the layout in place, so the nav stops highlighting the route
// the page left. Keep this in step with resolveActiveLinkState in ../links.ts.
const RESUX_ACTIVE_LINK_DEFAULT_CLASS = "resux-link-active";
const RESUX_ACTIVE_LINK_ATTRIBUTE = "data-rx-link-active";
const RESUX_ACTIVE_LINK_CURRENT = "page";
const RESUX_ACTIVE_LINK_SELECTOR = "a[" + RESUX_ACTIVE_LINK_ATTRIBUTE + "]";
const RESUX_ACTIVE_LINK_ORIGIN = "https://resux.local";

function activeLinkPathname(value) {
  const pathname = String(value || "/").split("?")[0].split("#")[0];
  if (!pathname || pathname === "/") return "/";
  const trimmed = trimClientTrailingSlashes(pathname);
  return trimmed || "/";
}

function currentActiveLinkPath() {
  if (typeof location !== "undefined" && location.pathname) return location.pathname + (location.search || "");
  const routePath = globalThis.__RESUX__?.route?.path;
  return typeof routePath === "string" && routePath ? routePath : "/";
}

function resolveActiveLinkState(href, currentPath) {
  const target = String(href == null ? "" : href).trim();
  if (!target || target.charAt(0) === "#" || target.slice(0, 2) === "//") return { active: false, exact: false };
  const current = activeLinkPathname(currentPath);
  let url;
  try {
    url = new URL(target, RESUX_ACTIVE_LINK_ORIGIN + current);
  } catch {
    return { active: false, exact: false };
  }
  if (url.origin !== RESUX_ACTIVE_LINK_ORIGIN) return { active: false, exact: false };
  const path = activeLinkPathname(url.pathname);
  const exact = path === current;
  return { active: exact || (path !== "/" && current.indexOf(path + "/") === 0), exact };
}

function applyActiveLinkState(element, currentPath) {
  if (!element || typeof element.getAttribute !== "function") return;
  const tokens = (element.getAttribute(RESUX_ACTIVE_LINK_ATTRIBUTE) || RESUX_ACTIVE_LINK_DEFAULT_CLASS).split(/\s+/).filter(Boolean);
  const state = resolveActiveLinkState(element.getAttribute("href") || "", currentPath);
  const classes = (element.getAttribute("class") || "").split(/\s+/).filter(Boolean);
  let changed = false;
  for (const token of tokens) {
    const at = classes.indexOf(token);
    if (state.active === (at !== -1)) continue;
    if (state.active) classes.push(token);
    else classes.splice(at, 1);
    changed = true;
  }
  if (changed) {
    if (classes.length) element.setAttribute("class", classes.join(" "));
    else element.removeAttribute("class");
  }
  if (state.exact) {
    if (element.getAttribute("aria-current") !== RESUX_ACTIVE_LINK_CURRENT) element.setAttribute("aria-current", RESUX_ACTIVE_LINK_CURRENT);
  } else if (element.getAttribute("aria-current") === RESUX_ACTIVE_LINK_CURRENT) {
    element.removeAttribute("aria-current");
  }
}

function syncActiveLinks(root) {
  const scope = root && typeof root.querySelectorAll === "function" ? root : (typeof document !== "undefined" ? document : null);
  if (!scope) return;
  const currentPath = currentActiveLinkPath();
  for (const element of scope.querySelectorAll(RESUX_ACTIVE_LINK_SELECTOR)) applyActiveLinkState(element, currentPath);
  if (scope.nodeType === 1 && typeof scope.matches === "function" && scope.matches(RESUX_ACTIVE_LINK_SELECTOR)) {
    applyActiveLinkState(scope, currentPath);
  }
}
`;

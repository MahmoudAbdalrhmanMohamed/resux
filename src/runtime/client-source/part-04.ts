// Client runtime source, part 4 of 9. Concatenated by getClientRuntimeSource() in ../index.ts.
export const clientRuntimePart04 = String.raw`
function resolveDeferredActivationTarget(targetOrSelector) {
  if (typeof targetOrSelector === "string") {
    return document.querySelector(targetOrSelector);
  }
  return targetOrSelector && targetOrSelector.nodeType === 1 ? targetOrSelector : null;
}

async function activateDeferredClientTarget(target) {
  if (!target || !target.isConnected) {
    return false;
  }
  if (target.hasAttribute("data-rx-vue-island")) {
    const payload = globalThis.__RESUX__;
    const islands = payload && payload.vueIslands ? payload.vueIslands : {};
    await mountVueIslandElement(target, islands);
    return mountedVueIslands.has(target);
  }
  if (target.matches && target.matches("[data-resux-enhancement], [use-client-enhancement]")) {
    await activateDeclaredClientEnhancement(target, true);
    return true;
  }
  return false;
}

// The resume bootstrap blocks a click before this runtime exists, and the router then declines some of those clicks: a
// hash-only href, a path it does not own, an element inside the link it ignores. Nothing has navigated and the native
// navigation is already prevented, so without this the click would simply be gone. It reads only the block mark the
// bootstrap set and the anchor, never the router's list of refusals, so the two cannot disagree about what one is.
function restoreBlockedNavigation(event) {
  if (!event.__resuxNavigationBlocked || event.__resuxNavigationRestored) {
    return false;
  }
  const actionTarget = event.target && event.target.closest ? event.target.closest("[data-rx-on-click]") : null;
  if (actionTarget && readEventModifiers(actionTarget, "click").includes("prevent")) {
    return false;
  }
  const anchor = event.target && event.target.closest ? event.target.closest("a[href]") : null;
  if (!anchor || typeof location === "undefined" || event.__rxFrom !== location.href) {
    return false;
  }
  event.__resuxNavigationRestored = true;
  location.assign(anchor.href);
  return true;
}

// A link that also carries a click handler runs the handler first and the navigation after it, but the browser's own
// navigation has to be blocked before the first await: a delegated handler awaits the scope resume, and by the time it
// returns Chrome has committed the native navigation. So the click listener decides the navigation synchronously,
// prevents the native one, and performs the client navigation once the handler has run. The handler keeps its say:
// calling event.preventDefault() marks the click cancelled, which is checked before the navigation is performed.
function handleLinkClickWithHandler(event) {
  const resolution = resolveNavigationClick(event);
  let cancelledByHandler = false;
  // Installed even when the router declined the click: the handler still gets its say about the navigation that the
  // restore would otherwise make.
  const nativePreventDefault = event.preventDefault;
  event.preventDefault = function () {
    cancelledByHandler = true;
    nativePreventDefault.call(this);
  };
  if (resolution) {
    nativePreventDefault.call(event);
  }
  void handleDelegatedEvent("click", event).then(() => {
    if (cancelledByHandler) {
      return;
    }
    if (!performNavigationClick(event, resolution)) {
      restoreBlockedNavigation(event);
    }
  }, () => {
    // The handler module failed to load: the click still belongs to the visitor, so it ends where the anchor says.
    restoreBlockedNavigation(event);
  });
}

function installResux() {
  globalThis.__RESUX_DISPATCH_RESUMED_EVENT__ = (eventName, event) => handleDelegatedEvent(eventName, event);
  globalThis.__RESUX_ACTIVATE_DEFERRED_TARGET__ = (target) => activateDeferredClientTarget(target);
  globalThis.__RESUX_RESUME_PAGE_SCOPES__ = () => resumePageScopesAtLoad();
  globalThis.__RESUX_ACTIVATE_DEFERRED__ = (targetOrSelector) => {
    const target = resolveDeferredActivationTarget(targetOrSelector);
    return target ? activateDeferredClientTarget(target) : Promise.resolve(false);
  };
  globalThis.__RESUX_USE_I18N__ = () => useClientI18n();
  globalThis.__RESUX_USE_LOCALE_PATH__ = () => useClientI18n().localePath;
  globalThis.__RESUX_USE_SWITCH_LOCALE_PATH__ = () => useClientI18n().switchLocalePath;
  if (globalThis.__RESUX_INSTALLED__) {
    return;
  }
  globalThis.__RESUX_INSTALLED__ = true;
  // The marker the inline bootstrap set: this is the moment the runtime registered, so the page is resumed whatever
  // the watchdog said. A watchdog that fired first (a slow connection, a throttled background tab) is corrected here
  // rather than left wrong - the marker reports the state now, not the state at the timeout.
  clearTimeout(globalThis.__rxWatch);
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.rxResume = "resumed";
  }
  const handleClickEvent = (event) => {
    // The click's own page, so the restore can tell a click the bootstrap blocked on this page from one it did not.
    // Guarded the way the router block below guards location: a host with a document but no location (a test harness,
    // a bare runtime) would otherwise throw here on every click and never reach the handler.
    if (typeof location !== "undefined") {
      event.__rxFrom = event.__rxFrom ?? location.href;
    }
    const hasClickHandler = Boolean(event.target && event.target.closest && event.target.closest("[data-rx-on-click]"));
    if (hasClickHandler) {
      handleLinkClickWithHandler(event);
      return;
    }
    if (!handleNavigationClick(event)) {
      restoreBlockedNavigation(event);
    }
  };
  // The resume bootstrap handles the first click before this runtime exists, and it cannot navigate on its own. It
  // calls this with the event it already blocked, so the handler and the navigation happen once, here.
  globalThis.__RESUX_HANDLE_CLICK__ = handleClickEvent;
  document.addEventListener("click", handleClickEvent);
  document.addEventListener("pointerover", (event) => {
    void prefetchNavigationTarget(event);
  });
  document.addEventListener("focusin", (event) => {
    void prefetchNavigationTarget(event);
  });
  for (const managedMediaType of MANAGED_MEDIA_EVENT_TYPES) {
    document.addEventListener(managedMediaType, handleManagedMediaEventCapture, true);
  }
  registerDelegatedEventsFromDom(document);
  document.addEventListener("resux:page:finish", () => {
    if (!collectDeclaredClientEnhancementElements(document).length) {
      return;
    }
    void scanClientEnhancements(document);
  });
  if (typeof window !== "undefined" && typeof history !== "undefined" && typeof location !== "undefined") {
    if (!globalThis.__RESUX_ROUTER__) {
      globalThis.__RESUX_ROUTER__ = createClientRouter();
    }
    if (managedPageLoadReady) {
      managedPageLoadReady = true;
    } else {
      const installedDoc = document;
      window.addEventListener("load", () => {
        managedPageLoadReady = true;
        initializeManagedMediaContent(installedDoc);
      }, { once: true });
    }
    window.addEventListener("popstate", (event) => {
      const eventViewTransition = event?.viewTransition;
      void navigateTo(location.pathname + location.search + location.hash, {
        replace: true,
        force: true,
        preserveScroll: true,
        ...(typeof eventViewTransition === "boolean" ? { viewTransition: eventViewTransition } : {}),
      });
    });
    if (!history.state || !history.state.__resux) {
      history.replaceState({ __resux: true, path: location.pathname + location.search }, "", location.href);
    }
  }
  if (typeof window !== "undefined") {
    window.__RESUX_APPLY_DEV_UPDATE__ = applyDevUpdate;
  }
  void initializeClientRuntime();
}

async function initializeClientRuntime() {
  const payload = globalThis.__RESUX__;
  if (!payload) {
    return;
  }
  reconcileDefaultTeleportTarget();
  mountManagedTeleports(document, { deferMissingTarget: true });
  await ensureClientPlugins(payload);
  reconcileDefaultTeleportTarget();
  mountManagedTeleports(document, { deferMissingTarget: true });
  const middlewareResult = await runClientRouteMiddleware(payload, { path: "", params: {}, query: {} });
  if (middlewareResult?.type === "redirect") {
    await navigateTo(middlewareResult.to, {
      replace: middlewareResult.replace ?? true,
      ...(typeof middlewareResult.viewTransition === "boolean" ? { viewTransition: middlewareResult.viewTransition } : {})
    });
    return;
  }
  if (middlewareResult?.type === "abort") {
    return;
  }
  void resumePendingAsyncData();
  initializeManagedRuntimeContent(document);
}

`;
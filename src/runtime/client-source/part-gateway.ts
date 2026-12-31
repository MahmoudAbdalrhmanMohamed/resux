// Lazy gateway for the managed media module (media.mjs). The capture listener preserves the
// synchronous error-swallowing behavior for every image/video while the module chunk loads.
export const clientRuntimeMediaGateway = String.raw`
const MANAGED_MEDIA_EVENT_TYPES = ["load", "error", "loadedmetadata", "loadeddata", "canplay", "play", "pause"];
let managedMediaModule = null;
let managedMediaModulePromise = null;
let managedMediaLoadWarningShown = false;
const pendingManagedMediaEvents = [];
function loadManagedMediaModule() {
  if (!managedMediaModulePromise) {
    managedMediaModulePromise = import("./media.mjs").then((module) => {
      managedMediaModule = module;
      for (const managedType of MANAGED_MEDIA_EVENT_TYPES) {
        document.removeEventListener(managedType, handleManagedMediaEventCapture, true);
      }
      module.installManagedMedia(pendingManagedMediaEvents.splice(0));
      return module;
    }).catch((error) => {
      // A blocked chunk must not surface as an uncaught error; a later media event retries.
      managedMediaModulePromise = null;
      if (!managedMediaLoadWarningShown) {
        managedMediaLoadWarningShown = true;
        console.warn("[resux] Media chunk failed to load; images and videos stay as rendered.", error);
      }
      return null;
    });
  }
  return managedMediaModulePromise;
}
function handleManagedMediaEventCapture(event) {
  if (managedMediaModule) {
    return;
  }
  const managedType = event && event.type;
  const target = event && event.target;
  if (!target || !target.tagName) {
    return;
  }
  const tag = String(target.tagName).toLowerCase();
  if (managedType === "error") {
    if (tag !== "img" && tag !== "source" && tag !== "video") {
      return;
    }
    const delegatedErrorTarget = target.closest ? target.closest("[data-rx-on-error]") : null;
    if (!delegatedErrorTarget) {
      if (typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
      } else if (typeof event.stopPropagation === "function") {
        event.stopPropagation();
      }
    }
  } else if (managedType === "load") {
    if (tag !== "img") {
      return;
    }
  } else if (tag !== "video") {
    return;
  }
  if (pendingManagedMediaEvents.length > 200) {
    pendingManagedMediaEvents.shift();
  }
  pendingManagedMediaEvents.push(event);
  void loadManagedMediaModule();
}
function rootHasManagedMedia(root) {
  const scope = root && typeof root.querySelector === "function" ? root : document;
  return Boolean(scope.querySelector("img, video, source"));
}
function initializeManagedMediaContent(root = document, options = {}) {
  if (options.dispatchPageEvents !== false) {
    dispatchPageReadyEvent(root);
  }
  if (!managedMediaModulePromise && !rootHasManagedMedia(root)) {
    return;
  }
  void loadManagedMediaModule().then((module) => {
    if (!module) {
      return;
    }
    module.activateDeferredLazyMedia(root);
    module.applyManagedVideoDefaultSpeeds(root);
    module.applyReducedMotionVideoPreference(root);
    module.initializeManagedVideoControls(root);
  });
}
`;

// Appended to the media module: registers the real listeners and replays the queued events.
export const clientRuntimeMediaInstall = String.raw`

function swallowManagedControlEvent(event) {
  if (!event) {
    return;
  }
  if (typeof event.preventDefault === "function") {
    event.preventDefault();
  }
  if (typeof event.stopImmediatePropagation === "function") {
    event.stopImmediatePropagation();
    return;
  }
  if (typeof event.stopPropagation === "function") {
    event.stopPropagation();
  }
}

function ensureManagedVideoFullscreenListeners() {
  if (managedVideoFullscreenListenersReady || typeof document === "undefined") {
    return;
  }
  managedVideoFullscreenListenersReady = true;
  const syncAllShells = () => {
    for (const shell of Array.from(managedVideoControlShells)) {
      if (!shell || !shell.isConnected) {
        managedVideoControlShells.delete(shell);
        continue;
      }
      const sync = managedVideoControlSyncByShell.get(shell);
      if (typeof sync === "function") {
        sync();
      }
    }
  };
  document.addEventListener("fullscreenchange", syncAllShells);
  document.addEventListener("webkitfullscreenchange", syncAllShells);
}

function isVideoControlTarget(target) {
  if (!target || !target.closest) {
    return false;
  }
  if (target.closest("[data-rx-video-zone], [data-resux-video-zone]")) {
    return false;
  }
  return Boolean(target.closest("[data-rx-video-controls], [data-resux-video-control], [data-rx-video-toggle], [data-rx-video-seek], [data-rx-video-volume], [data-rx-video-quality], [data-rx-video-speed], [data-rx-video-mute], [data-rx-video-fullscreen], [data-rx-video-skip-back-button], [data-rx-video-skip-forward-button], button, input, select, option, label, textarea, a"));
}

function shouldIgnoreManagedVideoStageInteraction(target) {
  if (!target || !target.closest) {
    return false;
  }
  if (target.closest("[data-rx-video-zone], [data-resux-video-zone]")) {
    return false;
  }
  return Boolean(
    target.closest("[data-resux-video-control], [data-rx-video-controls], button, input, select, textarea, a"),
  );
}

function installManagedMedia(queuedEvents = []) {
  document.addEventListener("load", handleManagedMediaLoad, true);
  document.addEventListener("error", handleManagedMediaError, true);
  document.addEventListener("loadedmetadata", handleManagedVideoReady, true);
  document.addEventListener("loadeddata", handleManagedVideoReady, true);
  document.addEventListener("canplay", handleManagedVideoReady, true);
  document.addEventListener("play", handleManagedVideoPlaybackState, true);
  document.addEventListener("pause", handleManagedVideoPlaybackState, true);
  for (const queuedEvent of queuedEvents) {
    try {
      const queuedType = queuedEvent && queuedEvent.type;
      if (queuedType === "load") {
        handleManagedMediaLoad(queuedEvent);
      } else if (queuedType === "error") {
        handleManagedMediaError(queuedEvent);
      } else if (queuedType === "play" || queuedType === "pause") {
        handleManagedVideoPlaybackState(queuedEvent);
      } else {
        handleManagedVideoReady(queuedEvent);
      }
    } catch {
    }
  }
}

export { activateDeferredLazyMedia, applyManagedVideoDefaultSpeeds, applyReducedMotionVideoPreference, initializeManagedVideoControls, installManagedMedia };
`;

// Appended to the runtime client entry so the media chunk can share these helpers.
export const clientRuntimeMediaSharedExports = `
export { dispatchManagedEvent, escapeHtml, escapeAttribute, isManagedMediaDebugEnabled, logManagedMediaDebug, managedPageLoadReady, RESUX_LAZY_PLACEHOLDER_SRC, RESUX_DEFAULT_PLACEHOLDER_SRC };
`;

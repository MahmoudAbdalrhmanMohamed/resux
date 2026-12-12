// Managed media (lazy images, managed video) runtime module. Emitted as media.mjs and
// code-split from the runtime client: it loads on demand when a page uses media.
export const clientRuntimeMediaBody = String.raw`
const lazyImageObservers = new Map();
const lazyVideoObservers = new Map();
const observedLazyImages = new Set();
const observedLazyVideos = new Set();
const lazyImageObserverByElement = new WeakMap();
const lazyVideoObserverByElement = new WeakMap();
const failedMediaSources = new Set();
const initializedVideoControlShells = new WeakSet();
const managedVideoControlSyncByShell = new WeakMap();
const managedVideoControlCleanupByShell = new WeakMap();
const managedVideoControlShells = new Set();
let managedVideoFullscreenListenersReady = false;

function activateDeferredLazyMedia(root = document) {
  cleanupDetachedLazyMedia();
  activateDeferredLazyImages(root);
  activateDeferredLazyVideos(root);
  if (isManagedMediaDebugEnabled()) {
    const lazyImages = root?.querySelectorAll ? root.querySelectorAll("img[data-rx-lazy-image='true']").length : 0;
    const lazyVideos = root?.querySelectorAll ? root.querySelectorAll("video[data-rx-lazy-video='true']").length : 0;
    logManagedMediaDebug("media-activation", { lazyImages, lazyVideos });
  }
}

function applyManagedVideoDefaultSpeeds(root = document) {
  const videos = root.querySelectorAll ? root.querySelectorAll("video[data-rx-video-default-speed]") : [];
  videos.forEach((video) => ensureManagedVideoElementDefaultSpeed(video));
}

function activateDeferredLazyImages(root = document) {
  const images = root.querySelectorAll ? root.querySelectorAll("img[data-rx-lazy-image='true']") : [];
  if (!images.length) {
    return;
  }
  for (const image of images) {
    if (!isManagedMediaConnected(image)) {
      continue;
    }
    if (
      image.getAttribute("data-rx-lazy-ready") === "true"
      || image.getAttribute("data-resux-revealed") === "true"
      || image.getAttribute("data-resux-loaded") === "true"
      || image.getAttribute("data-resux-error-handled") === "true"
      || observedLazyImages.has(image)
    ) {
      continue;
    }
    const observer = getLazyImageObserver(image);
    if (!observer) {
      revealDeferredLazyImage(image);
      continue;
    }
    observedLazyImages.add(image);
    lazyImageObserverByElement.set(image, observer);
    image.setAttribute("data-rx-lazy-observed", "true");
    image.setAttribute("data-resux-observed", "true");
    observer.observe(image);
  }
}

function getLazyImageObserver(image) {
  if (typeof IntersectionObserver !== "function") {
    return null;
  }
  const rootMargin = image.getAttribute("data-rx-lazy-root-margin") || "0px 0px";
  const thresholdRaw = Number(image.getAttribute("data-rx-lazy-threshold"));
  const threshold = Number.isFinite(thresholdRaw) ? Math.min(1, Math.max(0, thresholdRaw)) : 0;
  const key = rootMargin + "|" + String(threshold);
  if (lazyImageObservers.has(key)) {
    return lazyImageObservers.get(key);
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting && entry.intersectionRatio <= 0) {
        continue;
      }
      const target = entry.target;
      observer.unobserve(target);
      revealDeferredLazyImage(target);
    }
  }, { rootMargin, threshold });
  lazyImageObservers.set(key, observer);
  return observer;
}

function revealDeferredLazyImage(image) {
  if (!image || !isManagedMediaConnected(image)) {
    return;
  }
  unobserveLazyImage(image);

  if (
    image.getAttribute("data-rx-lazy-ready") === "true"
    || image.getAttribute("data-resux-revealed") === "true"
    || image.getAttribute("data-resux-loaded") === "true"
    || image.getAttribute("data-resux-error-handled") === "true"
  ) {
    return;
  }

  const targetSrc = image.getAttribute("data-rx-lazy-src") || image.getAttribute("data-src") || "";
  if (targetSrc && mediaSourceWasFailed(image, targetSrc)) {
    applyKnownImageFailure(image, targetSrc);
    return;
  }
  if (
    targetSrc
    && image.getAttribute("data-resux-loading") === "true"
    && mediaUrlsEqual(getCurrentMediaUrl(image), targetSrc, image)
  ) {
    return;
  }

  dispatchManagedEvent(image, "lazy-load-start");
  image.setAttribute("data-resux-revealed", "true");
  image.setAttribute("data-rx-lazy-pending", "true");
  image.setAttribute("data-rx-lazy-ready", "true");
  image.setAttribute("data-resux-loading", "true");
  image.setAttribute("data-resux-img", "loading");

  const picture = image.closest ? image.closest("picture") : null;
  if (picture && picture.querySelectorAll) {
    picture.setAttribute("data-resux-loading", "true");
    picture.querySelectorAll("source[data-rx-lazy-srcset]").forEach((source) => {
      const nextSrcset = source.getAttribute("data-rx-lazy-srcset");
      if (nextSrcset && !mediaSourceWasFailed(image, nextSrcset)) {
        source.setAttribute("srcset", nextSrcset);
      } else if (nextSrcset) {
        source.setAttribute("data-rx-failed-srcset", nextSrcset);
      }
      source.removeAttribute("data-rx-lazy-srcset");
      source.removeAttribute("data-srcset");
      const nextSizes = source.getAttribute("data-rx-lazy-sizes");
      if (nextSizes) {
        source.setAttribute("sizes", nextSizes);
      }
      source.removeAttribute("data-rx-lazy-sizes");
    });
  }

  const srcset = image.getAttribute("data-rx-lazy-srcset");
  if (srcset && !mediaSourceWasFailed(image, srcset)) {
    image.setAttribute("srcset", srcset);
  }
  image.removeAttribute("data-rx-lazy-srcset");
  image.removeAttribute("data-srcset");
  const sizes = image.getAttribute("data-rx-lazy-sizes");
  if (sizes) {
    image.setAttribute("sizes", sizes);
  }
  image.removeAttribute("data-rx-lazy-sizes");

  if (targetSrc && shouldAssignMediaSource(image, targetSrc)) {
    image.setAttribute("src", targetSrc);
  } else if (image.getAttribute("src") === RESUX_LAZY_PLACEHOLDER_SRC) {
    image.removeAttribute("src");
  }
  image.removeAttribute("data-rx-lazy-src");
  image.removeAttribute("data-src");
}

function activateDeferredLazyVideos(root = document) {
  const videos = root.querySelectorAll ? root.querySelectorAll("video[data-rx-lazy-video='true']") : [];
  if (!videos.length) {
    return;
  }
  const pageReady = managedPageLoadReady && (!root?.readyState || root.readyState === "complete");
  for (const video of videos) {
    if (!isManagedMediaConnected(video)) {
      continue;
    }
    if (
      video.getAttribute("data-rx-lazy-ready") === "true"
      || video.getAttribute("data-resux-revealed") === "true"
      || video.getAttribute("data-resux-loaded") === "true"
      || video.getAttribute("data-resux-error-handled") === "true"
      || observedLazyVideos.has(video)
    ) {
      continue;
    }
    const deferUntilReady = video.getAttribute("data-rx-video-defer-ready") === "true";
    const revealOnReady = video.getAttribute("data-rx-video-ready-reveal") === "true";
    if (deferUntilReady && !pageReady) {
      continue;
    }
    if (deferUntilReady && revealOnReady) {
      scheduleManagedVideoReveal(video);
      continue;
    }
    const observer = getLazyVideoObserver(video);
    if (!observer) {
      revealDeferredLazyVideo(video);
      continue;
    }
    observedLazyVideos.add(video);
    lazyVideoObserverByElement.set(video, observer);
    video.setAttribute("data-rx-lazy-observed", "true");
    video.setAttribute("data-resux-observed", "true");
    observer.observe(video);
  }
}

function getLazyVideoObserver(video) {
  if (typeof IntersectionObserver !== "function") {
    return null;
  }
  const rootMargin = video.getAttribute("data-rx-lazy-root-margin") || "320px 0px";
  const thresholdRaw = Number(video.getAttribute("data-rx-lazy-threshold"));
  const threshold = Number.isFinite(thresholdRaw) ? Math.min(1, Math.max(0, thresholdRaw)) : 0;
  const key = rootMargin + "|" + String(threshold);
  if (lazyVideoObservers.has(key)) {
    return lazyVideoObservers.get(key);
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting && entry.intersectionRatio <= 0) {
        continue;
      }
      const target = entry.target;
      observer.unobserve(target);
      revealDeferredLazyVideo(target);
    }
  }, { rootMargin, threshold });
  lazyVideoObservers.set(key, observer);
  return observer;
}

function scheduleManagedVideoReveal(video) {
  if (!video || !isManagedMediaConnected(video)) {
    return;
  }
  if (video.getAttribute("data-rx-video-reveal-scheduled") === "true") {
    return;
  }
  video.setAttribute("data-rx-video-reveal-scheduled", "true");
  const run = () => {
    video.removeAttribute("data-rx-video-reveal-scheduled");
    revealDeferredLazyVideo(video);
  };
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(run, { timeout: 1200 });
    return;
  }
  setTimeout(run, 0);
}

function revealDeferredLazyVideo(video) {
  if (!video || !isManagedMediaConnected(video)) {
    return;
  }
  unobserveLazyVideo(video);

  const sourceNodes = video.querySelectorAll
    ? video.querySelectorAll("source[data-rx-lazy-src]")
    : [];
  const targetSrc = video.getAttribute("data-rx-lazy-src") || video.getAttribute("data-src") || "";
  const firstSourceTarget = sourceNodes.length
    ? (sourceNodes[0].getAttribute("data-rx-lazy-src") || sourceNodes[0].getAttribute("data-src") || "")
    : "";
  const revealTarget = targetSrc || firstSourceTarget;
  const loadingTarget = video.getAttribute("data-rx-video-loading-src") || "";

  if (
    video.getAttribute("data-rx-lazy-ready") === "true"
    || video.getAttribute("data-resux-revealed") === "true"
    || video.getAttribute("data-resux-loaded") === "true"
    || video.getAttribute("data-resux-error-handled") === "true"
  ) {
    return;
  }
  if (video.getAttribute("data-resux-video-loading") === "true") {
    if (!loadingTarget || !revealTarget || mediaUrlsEqual(loadingTarget, revealTarget, video)) {
      logManagedMediaDebug("video-reveal-skip-loading", { revealTarget, loadingTarget });
      return;
    }
  }
  if (revealTarget && mediaSourceWasFailed(video, revealTarget)) {
    applyKnownVideoFailure(video, revealTarget);
    return;
  }
  const knownFailedTarget = video.getAttribute("data-resux-failed-src") || video.getAttribute("data-rx-failed-src") || "";
  if (knownFailedTarget && revealTarget && mediaUrlsEqual(knownFailedTarget, revealTarget, video)) {
    logManagedMediaDebug("video-reveal-skip-failed", { revealTarget });
    return;
  }

  logManagedMediaDebug("video-reveal-start", {
    revealTarget,
    lazySrc: targetSrc,
    sourceCount: sourceNodes.length
  });
  dispatchManagedEvent(video, "lazy-load-start");
  video.setAttribute("data-resux-revealed", "true");

  const preload = video.getAttribute("data-rx-lazy-preload") || "metadata";
  video.setAttribute("preload", preload);
  ensureManagedVideoElementDefaultSpeed(video);
  const revealPoster = video.getAttribute("data-rx-poster") || video.getAttribute("data-rx-placeholder-src");
  if (revealPoster) {
    video.setAttribute("poster", revealPoster);
  }
  let assignedSource = false;
  let assignedPrimarySrc = "";
  let firstFailedSource = "";
  sourceNodes.forEach((source) => {
    const nextSrc = source.getAttribute("data-rx-lazy-src");
    if (nextSrc && !mediaSourceWasFailed(video, nextSrc)) {
      source.setAttribute("src", nextSrc);
      if (!assignedPrimarySrc) {
        assignedPrimarySrc = nextSrc;
      }
      assignedSource = true;
      logManagedMediaDebug("video-source-assigned", { src: nextSrc });
    } else if (nextSrc && !firstFailedSource) {
      firstFailedSource = nextSrc;
    }
    source.removeAttribute("data-rx-lazy-src");
    source.removeAttribute("data-src");
  });
  if (targetSrc && sourceNodes.length === 0 && shouldAssignMediaSource(video, targetSrc)) {
    video.setAttribute("src", targetSrc);
    assignedPrimarySrc = targetSrc;
    assignedSource = true;
    logManagedMediaDebug("video-source-assigned", { src: targetSrc });
  }
  video.removeAttribute("data-rx-lazy-src");
  video.removeAttribute("data-src");
  video.removeAttribute("data-rx-lazy-video");
  if (!assignedSource) {
    const knownFailedSrc = firstFailedSource || targetSrc;
    if (knownFailedSrc) {
      applyKnownVideoFailure(video, knownFailedSrc);
    }
    return;
  }
  video.setAttribute("data-rx-lazy-pending", "true");
  video.setAttribute("data-rx-lazy-ready", "true");
  video.setAttribute("data-resux-loading", "true");
  video.setAttribute("data-resux-video-loading", "true");
  video.setAttribute("data-resux-video", "loading");
  if (assignedPrimarySrc) {
    video.setAttribute("data-rx-video-loading-src", assignedPrimarySrc);
  }

  if (typeof video.load === "function" && video.getAttribute("data-rx-load-called") !== "true") {
    video.setAttribute("data-rx-load-called", "true");
    try {
      logManagedMediaDebug("video-load", { src: assignedPrimarySrc || revealTarget || "" });
      video.load();
    } catch {
    }
  } else {
    logManagedMediaDebug("video-load-skip", { reason: "already-called" });
  }
  if (shouldAutoplayManagedVideo(video)) {
    attemptManagedVideoPlay(video);
  }
}

function applyReducedMotionVideoPreference(root = document) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return;
  }
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const videos = root.querySelectorAll ? root.querySelectorAll("video[data-rx-respect-reduced-motion='true']") : [];
  videos.forEach((video) => {
    if (video.getAttribute("data-rx-force-autoplay") === "true") {
      return;
    }
    video.removeAttribute("autoplay");
    if (typeof video.pause === "function") {
      video.pause();
    }
  });
}

function shouldAutoplayManagedVideo(video) {
  if (video.getAttribute("data-rx-autoplay-requested") !== "true") {
    return false;
  }
  if (video.getAttribute("data-rx-force-autoplay") === "true") {
    return true;
  }
  if (video.getAttribute("data-rx-respect-reduced-motion") !== "true") {
    return true;
  }
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function attemptManagedVideoPlay(video) {
  if (!video || video.getAttribute("data-rx-play-attempted") === "true") {
    return;
  }
  video.setAttribute("data-rx-play-attempted", "true");
  if (typeof video.play !== "function") {
    return;
  }
  const playResult = video.play();
  if (playResult && typeof playResult.catch === "function") {
    playResult.catch(() => {});
  }
}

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

function showManagedVideoFeedback(shell, text, tone = "neutral") {
  if (!shell || !shell.querySelector || typeof text !== "string" || text.trim().length === 0) {
    return;
  }
  const node = shell.querySelector("[data-rx-video-feedback]");
  if (!node) {
    return;
  }
  const payload = text.trim();
  if (!payload) {
    return;
  }
  if (node.__rxFeedbackTimer) {
    clearTimeout(node.__rxFeedbackTimer);
    node.__rxFeedbackTimer = 0;
  }
  node.textContent = payload;
  node.setAttribute("data-rx-video-feedback-visible", "true");
  node.setAttribute("data-rx-video-feedback-tone", tone);
  node.__rxFeedbackTimer = setTimeout(() => {
    node.removeAttribute("data-rx-video-feedback-visible");
    node.removeAttribute("data-rx-video-feedback-tone");
    node.__rxFeedbackTimer = 0;
  }, 520);
}

function toggleManagedVideoPlayback(video) {
  if (!video) {
    return;
  }
  if (video.paused) {
    const playResult = typeof video.play === "function" ? video.play() : undefined;
    if (playResult && typeof playResult.catch === "function") {
      playResult.catch(() => {});
    }
    return;
  }
  if (typeof video.pause === "function") {
    video.pause();
  }
}

function toggleManagedVideoFullscreen(shell) {
  if (!shell) {
    return;
  }
  const isFullscreen = Boolean(
    document.fullscreenElement && (document.fullscreenElement === shell || document.fullscreenElement.contains(shell))
  );
  if (isFullscreen) {
    if (typeof document.exitFullscreen === "function") {
      void document.exitFullscreen().catch(() => {});
    } else if (typeof document.webkitExitFullscreen === "function") {
      document.webkitExitFullscreen();
    }
    return;
  }
  if (typeof shell.requestFullscreen === "function") {
    void shell.requestFullscreen().catch(() => {});
  } else if (typeof shell.webkitRequestFullscreen === "function") {
    shell.webkitRequestFullscreen();
  }
}

function syncManagedVideoControlsHitArea(shell, customControlsEnabled) {
  if (!shell || !shell.style || typeof shell.style.setProperty !== "function") {
    return;
  }
  const stage = shell.querySelector ? shell.querySelector("[data-rx-video-stage]") : null;
  const controls = shell.querySelector ? shell.querySelector("[data-rx-video-controls]") : null;
  if (customControlsEnabled && stage && controls && stage.getBoundingClientRect && controls.getBoundingClientRect) {
    const stageRect = stage.getBoundingClientRect();
    const controlsRect = controls.getBoundingClientRect();
    const overlap = Math.max(0, stageRect.bottom - controlsRect.top + 8);
    if (Number.isFinite(overlap) && overlap > 0) {
      shell.style.setProperty("--rx-video-controls-hit-area", String(Math.ceil(overlap)) + "px");
      return;
    }
  }
  if (shell.getAttribute("data-rx-video-native-controls") === "true") {
    shell.style.setProperty("--rx-video-controls-hit-area", "4.25rem");
    return;
  }
  shell.style.setProperty("--rx-video-controls-hit-area", "0px");
}

function resolveManagedVideoState(video) {
  if (!video) {
    return "idle";
  }
  if (video.getAttribute("data-resux-error") === "true" || video.getAttribute("data-rx-error") === "true") {
    return "error";
  }
  if (video.getAttribute("data-rx-lazy-video") === "true" && video.getAttribute("data-rx-lazy-ready") !== "true") {
    return "idle";
  }
  if (video.getAttribute("data-resux-video-loading") === "true" || video.getAttribute("data-resux-loading") === "true") {
    return "loading";
  }
  if (!video.paused) {
    return "playing";
  }
  if (video.getAttribute("data-resux-loaded") === "true" && Number(video.currentTime) <= 0.01) {
    return "ready";
  }
  return "paused";
}

function resolveManagedVideoControlsLoad(shell) {
  return shell?.getAttribute?.("data-rx-video-controls-load") === "eager"
    ? "eager"
    : "lazy";
}

function resolveManagedVideoIconsLoad(shell) {
  return shell?.getAttribute?.("data-rx-video-icons-load") === "eager"
    ? "eager"
    : "lazy";
}

function isManagedVideoControlsActivated(shell) {
  return shell?.getAttribute?.("data-rx-video-controls-activated") === "true";
}

function activateManagedVideoControls(shell) {
  if (!shell) {
    return;
  }
  shell.setAttribute("data-rx-video-controls-activated", "true");
  shell.setAttribute("data-rx-video-controls-ready", "true");
  shell.setAttribute("data-resux-video-controls-ready", "true");
  if (resolveManagedVideoIconsLoad(shell) === "lazy") {
    shell.setAttribute("data-rx-video-icons-ready", "true");
  }
}

function scheduleManagedVideoControlsActivation(shell, sync) {
  if (!shell || resolveManagedVideoControlsLoad(shell) === "eager" || isManagedVideoControlsActivated(shell)) {
    return () => {};
  }

  let observer = null;
  let idleTimer = 0;
  let done = false;

  const cleanup = () => {
    if (observer && typeof observer.disconnect === "function") {
      observer.disconnect();
    }
    observer = null;
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = 0;
    }
    shell.removeEventListener("pointerdown", activateFromEvent, true);
    shell.removeEventListener("touchstart", activateFromEvent, true);
    shell.removeEventListener("focusin", activateFromEvent, true);
    shell.removeEventListener("mouseenter", activateFromEvent, true);
  };

  const activateNow = () => {
    if (done) {
      return;
    }
    done = true;
    cleanup();
    activateManagedVideoControls(shell);
    if (typeof sync === "function") {
      sync();
    }
  };

  const activateFromEvent = () => {
    activateNow();
  };

  shell.addEventListener("pointerdown", activateFromEvent, true);
  shell.addEventListener("touchstart", activateFromEvent, true);
  shell.addEventListener("focusin", activateFromEvent, true);
  shell.addEventListener("mouseenter", activateFromEvent, true);

  if (typeof IntersectionObserver === "function") {
    observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting || entry.intersectionRatio > 0)) {
        activateNow();
      }
    }, { rootMargin: "220px 0px" });
    observer.observe(shell);
  }

  idleTimer = setTimeout(() => {
    if (!isManagedMediaConnected(shell)) {
      return;
    }
    activateNow();
  }, 1400);

  return cleanup;
}

function initializeManagedVideoControls(root = document) {
  const shells = root.querySelectorAll ? root.querySelectorAll('[data-rx-video-shell="true"]') : [];
  if (!shells.length) {
    return;
  }
  shells.forEach((shell) => {
    if (initializedVideoControlShells.has(shell)) {
      const existingVideo = shell.querySelector ? shell.querySelector("video[data-resux-media='video']") : null;
      if (existingVideo) {
        updateManagedVideoControlShell(shell, existingVideo);
      }
      return;
    }

    const video = shell.querySelector ? shell.querySelector("video[data-resux-media='video']") : null;
    const stage = shell.querySelector ? shell.querySelector("[data-rx-video-stage]") : null;
    const toggleButton = shell.querySelector ? shell.querySelector("[data-rx-video-toggle]") : null;
    const muteButton = shell.querySelector ? shell.querySelector("[data-rx-video-mute]") : null;
    const fullscreenButton = shell.querySelector ? shell.querySelector("[data-rx-video-fullscreen]") : null;
    const skipBackButton = shell.querySelector ? shell.querySelector("[data-rx-video-skip-back-button]") : null;
    const skipForwardButton = shell.querySelector ? shell.querySelector("[data-rx-video-skip-forward-button]") : null;
    const speedButton = shell.querySelector ? shell.querySelector("[data-rx-video-speed]") : null;
    const qualitySelect = shell.querySelector ? shell.querySelector("[data-rx-video-quality]") : null;
    const leftZoneButton = shell.querySelector ? shell.querySelector("[data-rx-video-zone='left'], [data-rx-video-skip-back-zone]") : null;
    const centerZoneButton = shell.querySelector ? shell.querySelector("[data-rx-video-zone='center']") : null;
    const rightZoneButton = shell.querySelector ? shell.querySelector("[data-rx-video-zone='right'], [data-rx-video-skip-forward-zone]") : null;
    const seekInput = shell.querySelector ? shell.querySelector("[data-rx-video-seek]") : null;
    const volumeInput = shell.querySelector ? shell.querySelector("[data-rx-video-volume]") : null;
    if (!video) {
      return;
    }
    const customControlsEnabled = shell.getAttribute("data-rx-video-custom-controls") === "true";
    const hasCoreControls = Boolean(toggleButton && muteButton && fullscreenButton && seekInput && volumeInput);
    if (customControlsEnabled && !hasCoreControls) {
      return;
    }
    const hasInteractionZones = shell.getAttribute("data-rx-video-has-interaction-zones") === "true";
    if (!customControlsEnabled && !speedButton && !qualitySelect && !hasInteractionZones && !leftZoneButton && !rightZoneButton && !centerZoneButton) {
      return;
    }

    initializedVideoControlShells.add(shell);
    if (customControlsEnabled) {
      video.removeAttribute("controls");
    }
    if (resolveManagedVideoControlsLoad(shell) === "eager") {
      activateManagedVideoControls(shell);
    }
    syncManagedVideoControlsHitArea(shell, customControlsEnabled);
    ensureManagedVideoElementDefaultSpeed(video);
    ensureManagedVideoPlaybackSpeed(video, shell);
    if (volumeInput && Number.isFinite(video.volume)) {
      volumeInput.value = String(Math.min(1, Math.max(0, video.volume)));
    }
    const defaultQualityId = resolveManagedVideoDefaultQualityId(shell, parseManagedVideoQualityOptions(shell));
    if (defaultQualityId) {
      applyManagedVideoQuality(video, shell, defaultQualityId, {
        triggerLoad: false,
        preservePlayback: false,
        qualitySelect
      });
    }

    const sync = () => updateManagedVideoControlShell(shell, video);
    const cancelLazyActivation = scheduleManagedVideoControlsActivation(shell, sync);
    const syncEvents = ["play", "pause", "timeupdate", "loadedmetadata", "durationchange", "volumechange", "loadeddata", "canplay", "lazy-load-start", "lazy-load-complete", "ratechange"];
    const removeListeners = [];
    const bind = (target, eventName, handler, options) => {
      if (!target || typeof target.addEventListener !== "function") {
        return;
      }
      target.addEventListener(eventName, handler, options);
      removeListeners.push(() => {
        target.removeEventListener(eventName, handler, options);
      });
    };
    syncEvents.forEach((name) => bind(video, name, sync));

    let centerClickTimer = 0;
    const disposeShell = () => {
      if (centerClickTimer) {
        clearTimeout(centerClickTimer);
        centerClickTimer = 0;
      }
      cancelLazyActivation();
      while (removeListeners.length > 0) {
        const dispose = removeListeners.pop();
        try {
          dispose?.();
        } catch {}
      }
      managedVideoControlCleanupByShell.delete(shell);
      managedVideoControlSyncByShell.delete(shell);
      managedVideoControlShells.delete(shell);
    };
    shell.addEventListener("DOMNodeRemovedFromDocument", disposeShell, { once: true });
    managedVideoControlCleanupByShell.set(shell, disposeShell);
    managedVideoControlSyncByShell.set(shell, sync);
    managedVideoControlShells.add(shell);
    ensureManagedVideoFullscreenListeners();

    if (toggleButton) {
      bind(toggleButton, "click", (event) => {
        swallowManagedControlEvent(event);
        const wasPaused = Boolean(video.paused);
        toggleManagedVideoPlayback(video);
        const iconPlay = shell.getAttribute("data-rx-video-icon-play") || "Play";
        const iconPause = shell.getAttribute("data-rx-video-icon-pause") || "Pause";
        showManagedVideoFeedback(shell, wasPaused ? iconPlay : iconPause, wasPaused ? "play" : "pause");
        sync();
      });
    }

    if (muteButton) {
      bind(muteButton, "click", (event) => {
        swallowManagedControlEvent(event);
        if (video.muted || video.volume <= 0.01) {
          video.muted = false;
          if (video.volume <= 0.01) {
            video.volume = 0.6;
          }
        } else {
          video.muted = true;
        }
        sync();
      });
    }

    if (seekInput) {
      bind(seekInput, "input", (event) => {
        swallowManagedControlEvent(event);
        const duration = Number(video.duration);
        if (!Number.isFinite(duration) || duration <= 0) {
          return;
        }
        const ratio = Number(seekInput.value) / 100;
        video.currentTime = Math.min(duration, Math.max(0, duration * ratio));
        sync();
      });
    }

    if (volumeInput) {
      bind(volumeInput, "input", (event) => {
        swallowManagedControlEvent(event);
        const nextVolume = Math.min(1, Math.max(0, Number(volumeInput.value)));
        if (!Number.isFinite(nextVolume)) {
          return;
        }
        video.volume = nextVolume;
        video.muted = nextVolume <= 0.01;
        sync();
      });
    }

    const skipControlsEnabled = shell.getAttribute("data-rx-video-skip-controls") === "true";
    const clickToPlayEnabled = shell.getAttribute("data-rx-video-click-to-play") !== "false";
    const doubleClickFullscreenEnabled = shell.getAttribute("data-rx-video-double-click-fullscreen") !== "false";
    const skipBackwardSeconds = normalizeManagedVideoSkipSeconds(shell.getAttribute("data-rx-video-skip-backward"), 10);
    const skipForwardSeconds = normalizeManagedVideoSkipSeconds(shell.getAttribute("data-rx-video-skip-forward"), 10);
    const skipBy = (deltaSeconds, event, source = "zone") => {
      if (event) {
        swallowManagedControlEvent(event);
      }
      const duration = Number(video.duration);
      const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const next = Number.isFinite(duration) && duration > 0
        ? Math.min(duration, Math.max(0, current + deltaSeconds))
        : Math.max(0, current + deltaSeconds);
      video.currentTime = next;
      const absoluteSeconds = Math.abs(deltaSeconds);
      const labelValue = Number.isInteger(absoluteSeconds)
        ? String(Math.trunc(absoluteSeconds))
        : String(Math.round(absoluteSeconds * 100) / 100);
      showManagedVideoFeedback(
        shell,
        (deltaSeconds < 0 ? "-" : "+") + labelValue + "s",
        deltaSeconds < 0 ? "skip-back" : "skip-forward",
      );
      dispatchManagedEvent(video, "resux:video-skip", {
        delta: deltaSeconds,
        currentTime: next,
        source,
      });
      sync();
    };

    const handleCenterSingleClick = (event) => {
      if (!clickToPlayEnabled || shouldIgnoreManagedVideoStageInteraction(event.target)) {
        return;
      }
      swallowManagedControlEvent(event);
      if (centerClickTimer) {
        clearTimeout(centerClickTimer);
        centerClickTimer = 0;
      }
      centerClickTimer = setTimeout(() => {
        centerClickTimer = 0;
        const wasPaused = Boolean(video.paused);
        toggleManagedVideoPlayback(video);
        const iconPlay = shell.getAttribute("data-rx-video-icon-play") || "Play";
        const iconPause = shell.getAttribute("data-rx-video-icon-pause") || "Pause";
        showManagedVideoFeedback(shell, wasPaused ? iconPlay : iconPause, wasPaused ? "play" : "pause");
        sync();
      }, 220);
    };

    const resolveStageClickRatio = (event) => {
      if (!stage || typeof stage.getBoundingClientRect !== "function") {
        return null;
      }
      const rect = stage.getBoundingClientRect();
      if (!rect || !Number.isFinite(rect.width) || rect.width <= 0) {
        return null;
      }
      const clientX = Number(event.clientX);
      if (!Number.isFinite(clientX)) {
        return null;
      }
      const clampedX = Math.min(rect.width, Math.max(0, clientX - rect.left));
      return clampedX / rect.width;
    };

    if (stage) {
      bind(stage, "click", (event) => {
        if (!event || event.button !== 0 || shouldIgnoreManagedVideoStageInteraction(event.target)) {
          return;
        }
        const ratio = resolveStageClickRatio(event);
        if (ratio === null) {
          return;
        }
        if (skipControlsEnabled && ratio < (1 / 3)) {
          skipBy(-skipBackwardSeconds, event, "left-zone");
          return;
        }
        if (skipControlsEnabled && ratio > (2 / 3)) {
          skipBy(skipForwardSeconds, event, "right-zone");
          return;
        }
        handleCenterSingleClick(event);
      });
      bind(stage, "dblclick", (event) => {
        if (!doubleClickFullscreenEnabled || shouldIgnoreManagedVideoStageInteraction(event.target)) {
          return;
        }
        const ratio = resolveStageClickRatio(event);
        if (ratio === null || ratio < (1 / 3) || ratio > (2 / 3)) {
          return;
        }
        swallowManagedControlEvent(event);
        if (centerClickTimer) {
          clearTimeout(centerClickTimer);
          centerClickTimer = 0;
        }
        toggleManagedVideoFullscreen(shell);
        const icon = shell.getAttribute("data-rx-video-icon-fullscreen") || "Full";
        showManagedVideoFeedback(shell, icon, "fullscreen");
        sync();
      });
    }

    if (skipControlsEnabled && leftZoneButton) {
      bind(leftZoneButton, "click", (event) => {
        if (isVideoControlTarget(event.target)) {
          return;
        }
        skipBy(-skipBackwardSeconds, event, "left-zone-button");
      });
    }
    if (skipControlsEnabled && rightZoneButton) {
      bind(rightZoneButton, "click", (event) => {
        if (isVideoControlTarget(event.target)) {
          return;
        }
        skipBy(skipForwardSeconds, event, "right-zone-button");
      });
    }
    if (skipControlsEnabled && skipBackButton) {
      bind(skipBackButton, "click", (event) => {
        if (isVideoControlTarget(event.target) && event.target !== skipBackButton) {
          return;
        }
        skipBy(-skipBackwardSeconds, event, "control-back-button");
      });
    }
    if (skipControlsEnabled && skipForwardButton) {
      bind(skipForwardButton, "click", (event) => {
        if (isVideoControlTarget(event.target) && event.target !== skipForwardButton) {
          return;
        }
        skipBy(skipForwardSeconds, event, "control-forward-button");
      });
    }

    if (centerZoneButton) {
      bind(centerZoneButton, "click", (event) => {
        if (shouldIgnoreManagedVideoStageInteraction(event.target)) {
          return;
        }
        handleCenterSingleClick(event);
      });
      bind(centerZoneButton, "dblclick", (event) => {
        if (!doubleClickFullscreenEnabled || isVideoControlTarget(event.target)) {
          return;
        }
        swallowManagedControlEvent(event);
        if (centerClickTimer) {
          clearTimeout(centerClickTimer);
          centerClickTimer = 0;
        }
        toggleManagedVideoFullscreen(shell);
        sync();
      });
    }

    if (speedButton) {
      bind(speedButton, "click", (event) => {
        swallowManagedControlEvent(event);
        const nextSpeed = nextManagedVideoPlaybackSpeed(video, shell);
        if (!nextSpeed) {
          return;
        }
        applyManagedVideoPlaybackSpeed(video, shell, nextSpeed);
        showManagedVideoFeedback(shell, formatManagedVideoPlaybackRateLabel(nextSpeed), "speed");
        sync();
      });
    }

    if (qualitySelect) {
      bind(qualitySelect, "change", (event) => {
        swallowManagedControlEvent(event);
        applyManagedVideoQuality(video, shell, qualitySelect.value, {
          triggerLoad: true,
          preservePlayback: true,
          qualitySelect
        });
        const selectedOption = qualitySelect.options[qualitySelect.selectedIndex];
        const label = selectedOption?.textContent?.trim() || qualitySelect.value;
        if (label) {
          showManagedVideoFeedback(shell, label, "quality");
        }
        sync();
      });
      syncManagedVideoQualityControl(shell, video, qualitySelect);
    }

    if (fullscreenButton) {
      bind(fullscreenButton, "click", (event) => {
        swallowManagedControlEvent(event);
        toggleManagedVideoFullscreen(shell);
        const icon = shell.getAttribute("data-rx-video-icon-fullscreen") || "Full";
        showManagedVideoFeedback(shell, icon, "fullscreen");
        sync();
      });
    }

    sync();
  });
}

function updateManagedVideoControlShell(shell, video) {
  if (!shell || !video) {
    return;
  }
  const customControlsEnabled = shell.getAttribute("data-rx-video-custom-controls") === "true";
  const toggleButton = shell.querySelector ? shell.querySelector("[data-rx-video-toggle]") : null;
  const muteButton = shell.querySelector ? shell.querySelector("[data-rx-video-mute]") : null;
  const fullscreenButton = shell.querySelector ? shell.querySelector("[data-rx-video-fullscreen]") : null;
  const skipBackButton = shell.querySelector ? shell.querySelector("[data-rx-video-skip-back-button]") : null;
  const skipForwardButton = shell.querySelector ? shell.querySelector("[data-rx-video-skip-forward-button]") : null;
  const speedButton = shell.querySelector ? shell.querySelector("[data-rx-video-speed]") : null;
  const qualitySelect = shell.querySelector ? shell.querySelector("[data-rx-video-quality]") : null;
  const seekInput = shell.querySelector ? shell.querySelector("[data-rx-video-seek]") : null;
  const volumeInput = shell.querySelector ? shell.querySelector("[data-rx-video-volume]") : null;
  const currentTimeLabel = shell.querySelector ? shell.querySelector("[data-rx-video-current]") : null;
  const durationLabel = shell.querySelector ? shell.querySelector("[data-rx-video-duration]") : null;
  if (
    customControlsEnabled
    && (!toggleButton || !muteButton || !fullscreenButton || !seekInput || !volumeInput || !currentTimeLabel || !durationLabel)
  ) {
    return;
  }

  const lazyPending = video.getAttribute("data-rx-lazy-video") === "true" && video.getAttribute("data-rx-lazy-ready") !== "true";
  const controlsLoadMode = resolveManagedVideoControlsLoad(shell);
  const controlsActivated = controlsLoadMode === "eager" || isManagedVideoControlsActivated(shell);
  if (controlsActivated) {
    shell.setAttribute("data-rx-video-controls-activated", "true");
  }
  const controlsReady = (!lazyPending && controlsActivated) ? "true" : "false";
  shell.setAttribute("data-rx-video-controls-ready", controlsReady);
  shell.setAttribute("data-resux-video-controls-ready", controlsReady);
  const iconsLoadMode = resolveManagedVideoIconsLoad(shell);
  const iconsReady = iconsLoadMode === "eager" || controlsActivated;
  if (iconsReady) {
    shell.setAttribute("data-rx-video-icons-ready", "true");
  }
  syncManagedVideoControlsHitArea(shell, customControlsEnabled);
  const videoState = resolveManagedVideoState(video);
  shell.setAttribute("data-rx-video-state", videoState);
  shell.setAttribute("data-resux-video", videoState);
  video.setAttribute("data-resux-video", videoState);

  if (customControlsEnabled && toggleButton && muteButton && fullscreenButton && seekInput && volumeInput && currentTimeLabel && durationLabel) {
    const iconPlay = shell.getAttribute("data-rx-video-icon-play") || "\u25b6";
    const iconPause = shell.getAttribute("data-rx-video-icon-pause") || "\u275a\u275a";
    const iconMute = shell.getAttribute("data-rx-video-icon-mute") || "\ud83d\udd07";
    const iconUnmute = shell.getAttribute("data-rx-video-icon-unmute") || "\ud83d\udd0a";
    const iconFullscreen = shell.getAttribute("data-rx-video-icon-fullscreen") || "\u26f6";
    const iconExitFullscreen = shell.getAttribute("data-rx-video-icon-exit-fullscreen") || "\ud83d\uddd7";
    const iconSkipBack = shell.getAttribute("data-rx-video-icon-skip-backward") || "\u23ea";
    const iconSkipForward = shell.getAttribute("data-rx-video-icon-skip-forward") || "\u23e9";
    const iconPlayFallback = shell.getAttribute("data-rx-video-icon-play-fallback") || "Play";
    const iconPauseFallback = shell.getAttribute("data-rx-video-icon-pause-fallback") || "Pause";
    const iconMuteFallback = shell.getAttribute("data-rx-video-icon-mute-fallback") || "Mute";
    const iconUnmuteFallback = shell.getAttribute("data-rx-video-icon-unmute-fallback") || "Sound";
    const iconFullscreenFallback = shell.getAttribute("data-rx-video-icon-fullscreen-fallback") || "Full";
    const iconExitFullscreenFallback = shell.getAttribute("data-rx-video-icon-exit-fullscreen-fallback") || "Exit";
    const iconSkipBackFallback = shell.getAttribute("data-rx-video-icon-skip-backward-fallback") || "Back";
    const iconSkipForwardFallback = shell.getAttribute("data-rx-video-icon-skip-forward-fallback") || "Fwd";
    const showVolume = shell.getAttribute("data-rx-video-show-volume") !== "false";
    const showProgress = shell.getAttribute("data-rx-video-show-progress") !== "false";
    const showTime = shell.getAttribute("data-rx-video-show-time") !== "false";
    const showFullscreen = shell.getAttribute("data-rx-video-show-fullscreen") !== "false";
    const showSkipControls = shell.getAttribute("data-rx-video-skip-controls") === "true";
    const skipBackwardSeconds = normalizeManagedVideoSkipSeconds(shell.getAttribute("data-rx-video-skip-backward"), 10);
    const skipForwardSeconds = normalizeManagedVideoSkipSeconds(shell.getAttribute("data-rx-video-skip-forward"), 10);

    toggleButton.textContent = video.paused
      ? (iconsReady ? iconPlay : iconPlayFallback)
      : (iconsReady ? iconPause : iconPauseFallback);
    toggleButton.setAttribute("aria-label", video.paused ? "Play video" : "Pause video");

    const muted = video.muted || video.volume <= 0.01;
    muteButton.hidden = !showVolume;
    volumeInput.hidden = !showVolume;
    muteButton.textContent = muted
      ? (iconsReady ? iconMute : iconMuteFallback)
      : (iconsReady ? iconUnmute : iconUnmuteFallback);
    muteButton.setAttribute("aria-label", muted ? "Unmute video" : "Mute video");

    const duration = Number(video.duration);
    const currentTime = Number(video.currentTime);
    const hasDuration = Number.isFinite(duration) && duration > 0;
    const safeCurrentTime = Number.isFinite(currentTime) ? currentTime : 0;
    seekInput.hidden = !showProgress;
    currentTimeLabel.hidden = !showTime;
    durationLabel.hidden = !showTime;
    seekInput.value = hasDuration ? String(Math.min(100, Math.max(0, (safeCurrentTime / duration) * 100))) : "0";
    currentTimeLabel.textContent = formatManagedMediaTime(safeCurrentTime);
    durationLabel.textContent = formatManagedMediaTime(hasDuration ? duration : 0);

    const volumeValue = Number.isFinite(video.volume) ? video.volume : 0;
    volumeInput.value = String(Math.min(1, Math.max(0, volumeValue)));

    const isFullscreen = Boolean(
      document.fullscreenElement && (document.fullscreenElement === shell || document.fullscreenElement.contains(shell))
    );
    fullscreenButton.hidden = !showFullscreen;
    fullscreenButton.textContent = isFullscreen
      ? (iconsReady ? iconExitFullscreen : iconExitFullscreenFallback)
      : (iconsReady ? iconFullscreen : iconFullscreenFallback);
    fullscreenButton.setAttribute("aria-label", isFullscreen ? "Exit fullscreen" : "Enter fullscreen");

    if (skipBackButton) {
      const backwardLabel = Number.isInteger(skipBackwardSeconds)
        ? String(Math.trunc(skipBackwardSeconds)) + "s"
        : String(skipBackwardSeconds) + "s";
      skipBackButton.hidden = !showSkipControls;
      skipBackButton.textContent = iconsReady ? iconSkipBack : iconSkipBackFallback;
      skipBackButton.setAttribute("aria-label", "Skip backward " + backwardLabel);
    }
    if (skipForwardButton) {
      const forwardLabel = Number.isInteger(skipForwardSeconds)
        ? String(Math.trunc(skipForwardSeconds)) + "s"
        : String(skipForwardSeconds) + "s";
      skipForwardButton.hidden = !showSkipControls;
      skipForwardButton.textContent = iconsReady ? iconSkipForward : iconSkipForwardFallback;
      skipForwardButton.setAttribute("aria-label", "Skip forward " + forwardLabel);
    }
  }

  const speedControlEnabled = shell.getAttribute("data-rx-video-speed-control") === "true";
  if (speedButton) {
    const activeSpeed = ensureManagedVideoPlaybackSpeed(video, shell);
    const labelPrefix = shell.getAttribute("data-rx-video-speed-label") || "Speed";
    const showIcon = shell.getAttribute("data-rx-video-show-speed-icon") !== "false";
    const iconSpeed = shell.getAttribute("data-rx-video-icon-speed") || "\u00bb";
    const speedLabel = formatManagedVideoPlaybackRateLabel(activeSpeed);
    speedButton.hidden = !speedControlEnabled;
    speedButton.setAttribute("aria-label", labelPrefix + ": " + speedLabel);
    speedButton.textContent = ((showIcon && iconsReady) ? (iconSpeed + " ") : "") + speedLabel;
  }
  syncManagedVideoQualityControl(shell, video, qualitySelect);
}

function formatManagedMediaTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }
  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remaining = totalSeconds % 60;
  if (hours > 0) {
    return hours + ":" + String(minutes).padStart(2, "0") + ":" + String(remaining).padStart(2, "0");
  }
  return minutes + ":" + String(remaining).padStart(2, "0");
}

function normalizeManagedVideoSkipSeconds(value, fallback = 10) {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim().length > 0
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(120, Math.max(0.25, Math.round(parsed * 100) / 100));
}

function ensureManagedVideoElementDefaultSpeed(video) {
  if (!video || video.getAttribute("data-rx-video-default-speed-applied") === "true") {
    return;
  }
  const defaultSpeed = normalizeManagedVideoPlaybackSpeed(
    video.getAttribute("data-rx-video-default-speed")
  );
  if (!defaultSpeed) {
    return;
  }
  video.playbackRate = defaultSpeed;
  if (Number.isFinite(video.defaultPlaybackRate)) {
    video.defaultPlaybackRate = defaultSpeed;
  }
  video.setAttribute("data-rx-video-default-speed-applied", "true");
  video.setAttribute("data-rx-video-active-speed", String(defaultSpeed));
}

function normalizeManagedVideoPlaybackSpeed(value) {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string"
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }
  return Math.round(parsed * 100) / 100;
}

function readManagedVideoPlaybackSpeeds(shell) {
  const raw = shell?.getAttribute?.("data-rx-video-speeds") || "";
  const parsed = raw
    .split(",")
    .map((entry) => normalizeManagedVideoPlaybackSpeed(entry))
    .filter((entry) => Number.isFinite(entry));
  const uniqueSorted = [...new Set(parsed)].sort((left, right) => left - right);
  return uniqueSorted.length ? uniqueSorted : [0.5, 0.75, 1, 1.25, 1.5, 2];
}

function resolveManagedVideoDefaultSpeed(video, shell, speeds) {
  const fallback = speeds.includes(1) ? 1 : (speeds[0] || 1);
  const candidate = normalizeManagedVideoPlaybackSpeed(
    video.getAttribute("data-rx-video-default-speed")
    || shell.getAttribute("data-rx-video-default-speed")
  );
  if (!candidate) {
    return fallback;
  }
  if (speeds.includes(candidate)) {
    return candidate;
  }
  let nearest = speeds[0] || candidate;
  let nearestDelta = Math.abs(nearest - candidate);
  for (const speed of speeds) {
    const delta = Math.abs(speed - candidate);
    if (delta < nearestDelta) {
      nearest = speed;
      nearestDelta = delta;
    }
  }
  return nearest;
}

function resolveNearestManagedVideoSpeed(value, speeds) {
  const normalized = normalizeManagedVideoPlaybackSpeed(value);
  if (!normalized) {
    return speeds[0] || 1;
  }
  if (speeds.includes(normalized)) {
    return normalized;
  }
  let nearest = speeds[0] || normalized;
  let nearestDelta = Math.abs(nearest - normalized);
  for (const speed of speeds) {
    const delta = Math.abs(speed - normalized);
    if (delta < nearestDelta) {
      nearest = speed;
      nearestDelta = delta;
    }
  }
  return nearest;
}

function formatManagedVideoPlaybackRateLabel(value) {
  const normalized = normalizeManagedVideoPlaybackSpeed(value) || 1;
  const text = Number.isInteger(normalized) ? String(Math.trunc(normalized)) : String(normalized);
  return text + "x";
}

function managedVideoSpeedStorageKey(shell, video) {
  const explicit = shell?.getAttribute?.("data-rx-video-persist-speed-key")
    || video?.getAttribute?.("data-rx-video-persist-speed-key");
  if (typeof explicit === "string" && explicit.trim().length > 0) {
    return explicit.trim();
  }
  return "resux:video:playback-speed";
}

function readPersistedManagedVideoPlaybackSpeed(shell, video) {
  if (shell?.getAttribute?.("data-rx-video-persist-speed") !== "true" || typeof localStorage === "undefined") {
    return 0;
  }
  try {
    return normalizeManagedVideoPlaybackSpeed(localStorage.getItem(managedVideoSpeedStorageKey(shell, video))) || 0;
  } catch {
    return 0;
  }
}

function persistManagedVideoPlaybackSpeed(shell, video, speed) {
  if (shell?.getAttribute?.("data-rx-video-persist-speed") !== "true" || typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(managedVideoSpeedStorageKey(shell, video), String(speed));
  } catch {}
}

function applyManagedVideoPlaybackSpeed(video, shell, speed) {
  const normalized = normalizeManagedVideoPlaybackSpeed(speed);
  if (!normalized || !video) {
    return 0;
  }
  video.playbackRate = normalized;
  if (Number.isFinite(video.defaultPlaybackRate)) {
    video.defaultPlaybackRate = normalized;
  }
  if (shell && shell.setAttribute) {
    shell.setAttribute("data-rx-video-active-speed", String(normalized));
  }
  video.setAttribute("data-rx-video-active-speed", String(normalized));
  persistManagedVideoPlaybackSpeed(shell, video, normalized);
  return normalized;
}

function ensureManagedVideoPlaybackSpeed(video, shell) {
  const speeds = readManagedVideoPlaybackSpeeds(shell);
  const current = normalizeManagedVideoPlaybackSpeed(video.playbackRate);
  if (video.getAttribute("data-rx-video-speed-initialized") !== "true") {
    const persisted = readPersistedManagedVideoPlaybackSpeed(shell, video);
    const initial = persisted
      ? resolveNearestManagedVideoSpeed(persisted, speeds)
      : resolveManagedVideoDefaultSpeed(video, shell, speeds);
    video.setAttribute("data-rx-video-speed-initialized", "true");
    return applyManagedVideoPlaybackSpeed(video, shell, initial);
  }
  if (current && speeds.some((speed) => Math.abs(speed - current) < 0.001)) {
    if (shell && shell.setAttribute) {
      shell.setAttribute("data-rx-video-active-speed", String(current));
    }
    video.setAttribute("data-rx-video-active-speed", String(current));
    return current;
  }
  const next = current
    ? resolveNearestManagedVideoSpeed(current, speeds)
    : resolveManagedVideoDefaultSpeed(video, shell, speeds);
  return applyManagedVideoPlaybackSpeed(video, shell, next);
}

function nextManagedVideoPlaybackSpeed(video, shell) {
  const speedControlEnabled = shell?.getAttribute?.("data-rx-video-speed-control") === "true";
  if (!speedControlEnabled) {
    return 0;
  }
  const speeds = readManagedVideoPlaybackSpeeds(shell);
  if (!speeds.length) {
    return 0;
  }
  const current = ensureManagedVideoPlaybackSpeed(video, shell);
  if (!current) {
    return speeds[0];
  }
  const index = speeds.findIndex((speed) => Math.abs(speed - current) < 0.001);
  const nextIndex = index >= 0 ? (index + 1) % speeds.length : 0;
  return speeds[nextIndex];
}

function normalizeManagedVideoQualityId(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    return undefined;
  }
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || undefined;
}

function parseManagedVideoQualityOptions(shell) {
  const raw = shell?.getAttribute?.("data-rx-video-qualities") || "";
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const resolved = [];
    const seenIds = new Set();
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        continue;
      }
      const id = normalizeManagedVideoQualityId(entry.id);
      if (!id || seenIds.has(id)) {
        continue;
      }
      const sources = Array.isArray(entry.sources)
        ? entry.sources
          .filter((item) => item && typeof item === "object" && !Array.isArray(item))
          .map((item) => ({
            src: typeof item.src === "string" ? item.src.trim() : "",
            type: typeof item.type === "string" ? item.type.trim() : ""
          }))
          .filter((item) => item.src.length > 0)
        : [];
      if (!sources.length) {
        continue;
      }
      seenIds.add(id);
      resolved.push({
        id,
        label: typeof entry.label === "string" && entry.label.trim().length > 0
          ? entry.label.trim()
          : id.toUpperCase(),
        sources
      });
    }
    return resolved;
  } catch {
    return [];
  }
}

function resolveManagedVideoDefaultQualityId(shell, options) {
  const configured = normalizeManagedVideoQualityId(shell?.getAttribute?.("data-rx-video-default-quality"));
  if (configured && options.some((entry) => entry.id === configured)) {
    return configured;
  }
  return options[0]?.id;
}

function signatureManagedVideoSources(sources) {
  return (Array.isArray(sources) ? sources : [])
    .map((entry) => {
      const type = entry?.type ? String(entry.type).trim() : "";
      return String(entry?.src || "") + (type ? "|" + type : "");
    })
    .join("||");
}

function applyManagedVideoLazyQualitySources(video, sources) {
  if (!video || !Array.isArray(sources) || sources.length === 0) {
    return;
  }
  const primary = sources[0]?.src || "";
  if (primary) {
    video.setAttribute("data-rx-lazy-src", primary);
    video.setAttribute("data-src", primary);
  }
  const sourceNodes = video.querySelectorAll ? Array.from(video.querySelectorAll("source")) : [];
  const ownerDocument = video.ownerDocument;
  for (let index = sourceNodes.length; index < sources.length; index++) {
    if (!ownerDocument || !ownerDocument.createElement) {
      break;
    }
    const node = ownerDocument.createElement("source");
    video.appendChild(node);
    sourceNodes.push(node);
  }
  for (let index = 0; index < sourceNodes.length; index++) {
    const node = sourceNodes[index];
    const source = sources[index];
    if (!source) {
      node.remove();
      continue;
    }
    node.removeAttribute("src");
    node.removeAttribute("data-rx-failed-src");
    node.setAttribute("data-rx-lazy-src", source.src);
    node.setAttribute("data-src", source.src);
    if (source.type) {
      node.setAttribute("type", source.type);
    } else {
      node.removeAttribute("type");
    }
  }
}

function applyManagedVideoQuality(video, shell, qualityId, options = {}) {
  if (!video || !shell) {
    return false;
  }
  const qualityOptions = parseManagedVideoQualityOptions(shell);
  if (!qualityOptions.length) {
    return false;
  }
  const normalizedId = normalizeManagedVideoQualityId(qualityId);
  const fallbackId = resolveManagedVideoDefaultQualityId(shell, qualityOptions);
  const target = qualityOptions.find((entry) => entry.id === normalizedId)
    || qualityOptions.find((entry) => entry.id === fallbackId)
    || qualityOptions[0];
  if (!target || !Array.isArray(target.sources) || target.sources.length === 0) {
    return false;
  }

  const targetId = target.id;
  const targetSignature = signatureManagedVideoSources(target.sources);
  const currentSignature = shell.getAttribute("data-rx-video-active-source-signature") || "";
  const previousQualityId = normalizeManagedVideoQualityId(
    video.getAttribute("data-rx-video-active-quality")
    || shell.getAttribute("data-rx-video-active-quality"),
  );
  const isLazyPending = video.getAttribute("data-rx-lazy-video") === "true"
    && video.getAttribute("data-rx-lazy-ready") !== "true";

  shell.setAttribute("data-rx-video-active-quality", targetId);
  video.setAttribute("data-rx-video-active-quality", targetId);
  if (options.qualitySelect && options.qualitySelect.value !== targetId) {
    options.qualitySelect.value = targetId;
  }

  if (isLazyPending) {
    shell.setAttribute("data-rx-video-active-source-signature", targetSignature);
    video.setAttribute("data-rx-video-active-source-signature", targetSignature);
    applyManagedVideoLazyQualitySources(video, target.sources);
    return true;
  }

  if (targetSignature === currentSignature) {
    return false;
  }
  const failedQuality = normalizeManagedVideoQualityId(video.getAttribute("data-rx-video-failed-quality"));
  if (failedQuality && failedQuality === targetId && video.getAttribute("data-resux-error-handled") === "true") {
    return false;
  }

  shell.setAttribute("data-rx-video-active-source-signature", targetSignature);
  video.setAttribute("data-rx-video-active-source-signature", targetSignature);
  video.setAttribute("data-rx-video-active-quality", targetId);
  video.removeAttribute("data-resux-error");
  video.removeAttribute("data-rx-error");
  video.removeAttribute("data-resux-error-handled");
  video.removeAttribute("data-rx-video-failed-quality");
  video.removeAttribute("data-rx-load-called");
  video.removeAttribute("data-rx-lazy-src");
  video.removeAttribute("data-src");
  video.removeAttribute("src");

  const sourceNodes = video.querySelectorAll ? Array.from(video.querySelectorAll("source")) : [];
  const ownerDocument = video.ownerDocument;
  for (let index = sourceNodes.length; index < target.sources.length; index++) {
    if (!ownerDocument || !ownerDocument.createElement) {
      break;
    }
    const node = ownerDocument.createElement("source");
    video.appendChild(node);
    sourceNodes.push(node);
  }

  for (let index = 0; index < sourceNodes.length; index++) {
    const node = sourceNodes[index];
    const source = target.sources[index];
    if (!source) {
      node.remove();
      continue;
    }
    node.setAttribute("src", source.src);
    node.removeAttribute("data-rx-lazy-src");
    node.removeAttribute("data-src");
    node.removeAttribute("data-rx-failed-src");
    if (source.type) {
      node.setAttribute("type", source.type);
    } else {
      node.removeAttribute("type");
    }
  }

  const preservePlayback = options.preservePlayback !== false;
  const wasPlaying = preservePlayback && !video.paused;
  const previousTime = preservePlayback && Number.isFinite(video.currentTime) && video.currentTime > 0
    ? Number(video.currentTime)
    : 0;
  const previousPlaybackRate = preservePlayback && Number.isFinite(video.playbackRate) && video.playbackRate > 0
    ? Number(video.playbackRate)
    : 0;
  const previousVolume = preservePlayback && Number.isFinite(video.volume)
    ? Number(video.volume)
    : undefined;
  const previousMuted = preservePlayback ? Boolean(video.muted) : undefined;

  video.setAttribute("data-rx-video-pending-quality", targetId);
  if (previousQualityId && previousQualityId !== targetId) {
    video.setAttribute("data-rx-video-previous-quality", previousQualityId);
  } else {
    video.removeAttribute("data-rx-video-previous-quality");
  }

  video.setAttribute("data-resux-loading", "true");
  video.setAttribute("data-resux-video-loading", "true");
  video.setAttribute("data-resux-video", "loading");
  video.setAttribute("data-rx-video-loading-src", target.sources[0].src);
  const restorePlayback = () => {
    if (previousPlaybackRate > 0) {
      video.playbackRate = previousPlaybackRate;
      if (Number.isFinite(video.defaultPlaybackRate)) {
        video.defaultPlaybackRate = previousPlaybackRate;
      }
    }
    if (previousVolume !== undefined) {
      video.volume = Math.min(1, Math.max(0, previousVolume));
    }
    if (previousMuted !== undefined) {
      video.muted = previousMuted;
    }
    if (previousTime > 0 && Number.isFinite(video.duration) && video.duration > 0) {
      video.currentTime = Math.min(video.duration, Math.max(0, previousTime));
    }
    if (wasPlaying) {
      attemptManagedVideoPlay(video);
    }
  };
  if (previousTime > 0 || wasPlaying) {
    video.addEventListener("loadedmetadata", restorePlayback, { once: true });
    video.addEventListener("canplay", restorePlayback, { once: true });
  }
  if (options.triggerLoad === false) {
    return true;
  }
  if (typeof video.load === "function") {
    try {
      video.load();
    } catch {
    }
  }
  return true;
}

function syncManagedVideoQualityControl(shell, video, qualitySelect) {
  if (!qualitySelect || !shell || !video) {
    return;
  }
  const qualityControlEnabled = shell.getAttribute("data-rx-video-quality-control") === "true";
  const options = qualityControlEnabled ? parseManagedVideoQualityOptions(shell) : [];
  const hasQualityOptions = qualityControlEnabled && options.length > 0;
  qualitySelect.hidden = !hasQualityOptions;
  if (!hasQualityOptions) {
    return;
  }
  const knownValues = new Set(Array.from(qualitySelect.options).map((entry) => entry.value));
  if (knownValues.size !== options.length || options.some((entry) => !knownValues.has(entry.id))) {
    qualitySelect.innerHTML = options
      .map((entry) => '<option value="' + escapeAttribute(entry.id) + '">' + escapeHtml(entry.label) + '</option>')
      .join("");
  }
  const active = normalizeManagedVideoQualityId(
    video.getAttribute("data-rx-video-active-quality")
    || shell.getAttribute("data-rx-video-active-quality")
    || resolveManagedVideoDefaultQualityId(shell, options)
  );
  if (active && qualitySelect.value !== active) {
    qualitySelect.value = active;
  }
}


function finalizeManagedImageReady(target) {
  if (!target) {
    return;
  }
  if (target.getAttribute("data-rx-lazy-pending") === "true") {
    target.removeAttribute("data-rx-lazy-pending");
    dispatchManagedEvent(target, "lazy-load-complete");
  }
  target.setAttribute("data-resux-loaded", "true");
  target.removeAttribute("data-resux-loading");
  target.removeAttribute("data-rx-image-decode-pending");
  target.setAttribute("data-resux-img", "loaded");
  clearManagedPlaceholderState(target);
}

function handleManagedMediaLoad(event) {
  const target = event && event.target;
  if (!target || !target.tagName) {
    return;
  }
  const tag = String(target.tagName).toLowerCase();
  if (tag !== "img") {
    return;
  }
  if (target.getAttribute("data-rx-lazy-image") === "true" && target.getAttribute("data-rx-lazy-ready") !== "true") {
    return;
  }
  if (target.getAttribute("data-rx-image-decode-pending") === "true") {
    return;
  }
  if (typeof target.decode === "function") {
    target.setAttribute("data-rx-image-decode-pending", "true");
    let decoded = false;
    const timeout = setTimeout(() => {
      if (!decoded) {
        finalizeManagedImageReady(target);
      }
    }, 250);
    target.decode()
      .then(() => {
        decoded = true;
        clearTimeout(timeout);
        finalizeManagedImageReady(target);
      })
      .catch(() => {
        decoded = true;
        clearTimeout(timeout);
        finalizeManagedImageReady(target);
      });
    return;
  }
  finalizeManagedImageReady(target);
}

function handleManagedVideoReady(event) {
  const target = event && event.target;
  if (!target || !target.tagName || String(target.tagName).toLowerCase() !== "video") {
    return;
  }

  ensureManagedVideoElementDefaultSpeed(target);

  if ((event.type === "loadedmetadata" || event.type === "canplay") && shouldAutoplayManagedVideo(target)) {
    attemptManagedVideoPlay(target);
  }
  if (event.type !== "loadedmetadata" && event.type !== "loadeddata" && event.type !== "canplay") {
    return;
  }
  if (target.getAttribute("data-rx-lazy-pending") === "true") {
    target.removeAttribute("data-rx-lazy-pending");
    dispatchManagedEvent(target, "lazy-load-complete");
  }
  target.setAttribute("data-resux-loaded", "true");
  target.removeAttribute("data-resux-loading");
  target.removeAttribute("data-resux-video-loading");
  target.removeAttribute("data-rx-video-loading-src");
  target.removeAttribute("data-rx-video-pending-quality");
  target.removeAttribute("data-rx-video-previous-quality");
  logManagedMediaDebug("video-ready", {
    type: event.type,
    src: getCurrentVideoUrl(target)
  });
  clearManagedPlaceholderState(target);
  if (target.getAttribute("data-rx-placeholder-src")) {
    const realPoster = target.getAttribute("data-rx-poster");
    if (realPoster) {
      target.setAttribute("poster", realPoster);
    } else {
      target.removeAttribute("poster");
    }
  }
  target.setAttribute("data-resux-video", resolveManagedVideoState(target));
}

function handleManagedVideoPlaybackState(event) {
  const target = event && event.target;
  if (!target || !target.tagName || String(target.tagName).toLowerCase() !== "video") {
    return;
  }
  target.setAttribute("data-resux-video", resolveManagedVideoState(target));
}

function handleManagedMediaError(event) {
  const target = event && event.target;
  if (!target || !target.tagName) {
    return;
  }
  const tag = String(target.tagName).toLowerCase();
  if (tag !== "img" && tag !== "source" && tag !== "video") {
    return;
  }
  const delegatedErrorTarget = target.closest
    ? target.closest("[data-rx-on-error]")
    : null;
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
  try {
    if (tag === "img") {
      handleManagedImageError(target);
      return;
    }

    if (tag === "source") {
      const parentVideo = target.parentElement && String(target.parentElement.tagName || "").toLowerCase() === "video"
        ? target.parentElement
        : null;
      if (parentVideo) {
        markFailedMediaSource(parentVideo, target.getAttribute("src") || target.getAttribute("data-rx-lazy-src") || "");
        // A <source> that fails fires its error on the <source>, never on the <video>: the browser moves to the next
        // source, and once the last one has failed the element sits at readyState 0 with no error of its own, so a page
        // has nothing to react to and nothing to show. A video whose every source has failed is in its error state,
        // which is the state the error path already renders (revealed, poster fallback, data-rx-error).
        const sources = parentVideo.querySelectorAll
          ? Array.prototype.slice.call(parentVideo.querySelectorAll("source"))
          : [];
        const everySourceFailed = sources.length > 0 && sources.every((source) => mediaSourceWasFailed(
          parentVideo,
          source.getAttribute("src") || source.getAttribute("data-rx-lazy-src") || "",
        ));
        if (everySourceFailed) {
          handleManagedVideoError(parentVideo);
        }
      }
      return;
    }

    if (tag === "video") {
      handleManagedVideoError(target);
    }
  } catch {
  }
}

function handleManagedImageError(target) {
  if (!isManagedMediaConnected(target)) {
    return;
  }
  if (target.getAttribute("data-rx-lazy-image") === "true" && target.getAttribute("data-rx-lazy-ready") !== "true") {
    return;
  }

  unobserveLazyImage(target);
  const failedSrc = getCurrentMediaUrl(target) || target.getAttribute("data-rx-lazy-src") || "";
  markFailedMediaSource(target, failedSrc);
  target.setAttribute("data-resux-revealed", "true");
  target.setAttribute("data-resux-error", "true");
  target.setAttribute("data-rx-error", "true");
  target.setAttribute("data-resux-img", "error");
  target.removeAttribute("data-resux-loading");
  target.removeAttribute("data-rx-image-decode-pending");
  disablePictureSources(target);

  const fallbackSrc = target.getAttribute("data-rx-fallback-src");
  if (target.getAttribute("data-resux-error-handled") === "true") {
    if (
      target.getAttribute("data-rx-fallback-active") === "true"
      && fallbackSrc
      && mediaUrlsEqual(failedSrc, fallbackSrc, target)
    ) {
      showManagedImagePlaceholder(target, failedSrc);
    }
    return;
  }

  if (fallbackSrc && shouldAssignMediaSource(target, fallbackSrc)) {
    markMediaErrorHandled(target);
    target.setAttribute("data-rx-fallback-used", "true");
    target.setAttribute("data-rx-fallback-active", "true");
    target.setAttribute("data-resux-fallback-active", "true");
    target.removeAttribute("srcset");
    target.removeAttribute("sizes");
    target.removeAttribute("data-rx-lazy-srcset");
    target.removeAttribute("data-rx-lazy-sizes");
    target.setAttribute("src", fallbackSrc);
    return;
  }

  markMediaErrorHandled(target);
  showManagedImagePlaceholder(target, failedSrc);
}

function applyKnownImageFailure(target, failedSrc) {
  markFailedMediaSource(target, failedSrc);
  target.setAttribute("data-resux-revealed", "true");
  target.setAttribute("data-resux-error", "true");
  target.setAttribute("data-rx-error", "true");
  target.setAttribute("data-resux-img", "error");
  target.removeAttribute("data-resux-loading");
  target.removeAttribute("data-rx-image-decode-pending");
  disablePictureSources(target);
  const fallbackSrc = target.getAttribute("data-rx-fallback-src");
  markMediaErrorHandled(target);
  if (fallbackSrc && shouldAssignMediaSource(target, fallbackSrc)) {
    target.setAttribute("data-rx-fallback-used", "true");
    target.setAttribute("data-rx-fallback-active", "true");
    target.setAttribute("data-resux-fallback-active", "true");
    target.removeAttribute("srcset");
    target.removeAttribute("sizes");
    target.setAttribute("src", fallbackSrc);
    return;
  }
  showManagedImagePlaceholder(target, failedSrc);
}

function handleManagedVideoError(video) {
  if (!isManagedMediaConnected(video)) {
    return;
  }

  const failedSrc = getCurrentVideoUrl(video);
  const pendingQuality = normalizeManagedVideoQualityId(video.getAttribute("data-rx-video-pending-quality"));
  const previousQuality = normalizeManagedVideoQualityId(video.getAttribute("data-rx-video-previous-quality"));
  logManagedMediaDebug("video-error", { failedSrc });
  markFailedMediaSource(video, failedSrc);
  if (pendingQuality) {
    video.setAttribute("data-rx-video-failed-quality", pendingQuality);
  }
  if (pendingQuality && previousQuality && pendingQuality !== previousQuality) {
    const shell = video.closest ? video.closest('[data-rx-video-shell="true"]') : null;
    if (shell) {
      const qualitySelect = shell.querySelector ? shell.querySelector("[data-rx-video-quality]") : null;
      const reverted = applyManagedVideoQuality(video, shell, previousQuality, {
        triggerLoad: true,
        preservePlayback: true,
        qualitySelect,
      });
      if (reverted) {
        showManagedVideoFeedback(shell, previousQuality.toUpperCase(), "quality");
        return;
      }
    }
  }
  video.setAttribute("data-resux-revealed", "true");
  video.setAttribute("data-resux-error", "true");
  video.setAttribute("data-rx-error", "true");
  video.setAttribute("data-resux-video", "error");
  video.removeAttribute("data-resux-loading");
  video.removeAttribute("data-resux-video-loading");
  video.removeAttribute("data-rx-video-loading-src");
  video.removeAttribute("data-rx-video-pending-quality");
  video.removeAttribute("data-rx-video-previous-quality");
  video.removeAttribute("data-rx-lazy-video");
  video.setAttribute("data-rx-lazy-ready", "true");

  unobserveLazyVideo(video);
  if (video.getAttribute("data-resux-error-handled") === "true") {
    return;
  }

  markMediaErrorHandled(video);
  clearManagedVideoSources(video);
  applyVideoPosterFallback(video, failedSrc);
}

function applyKnownVideoFailure(video, failedSrc) {
  logManagedMediaDebug("video-known-failure", { failedSrc });
  markFailedMediaSource(video, failedSrc);
  const pendingQuality = normalizeManagedVideoQualityId(video.getAttribute("data-rx-video-pending-quality"));
  if (pendingQuality) {
    video.setAttribute("data-rx-video-failed-quality", pendingQuality);
  }
  video.setAttribute("data-resux-revealed", "true");
  video.setAttribute("data-resux-error", "true");
  video.setAttribute("data-rx-error", "true");
  video.setAttribute("data-resux-video", "error");
  video.removeAttribute("data-resux-loading");
  video.removeAttribute("data-resux-video-loading");
  video.removeAttribute("data-rx-video-loading-src");
  video.removeAttribute("data-rx-video-pending-quality");
  video.removeAttribute("data-rx-video-previous-quality");
  video.removeAttribute("data-rx-lazy-video");
  video.setAttribute("data-rx-lazy-ready", "true");
  markMediaErrorHandled(video);
  clearManagedVideoSources(video);
  applyVideoPosterFallback(video, failedSrc);
}

function applyVideoPosterFallback(video, failedSrc) {
  const fallbackPoster = video.getAttribute("data-rx-fallback-poster");
  if (fallbackPoster && !mediaUrlsEqual(video.getAttribute("poster") || "", fallbackPoster, video)) {
    video.setAttribute("poster", fallbackPoster);
    video.setAttribute("data-rx-fallback-active", "true");
    video.setAttribute("data-resux-fallback-active", "true");
    return;
  }

  const placeholder = video.getAttribute("data-rx-placeholder-src");
  if (placeholder && !mediaUrlsEqual(placeholder, failedSrc, video)) {
    video.setAttribute("poster", placeholder);
    video.setAttribute("data-rx-placeholder-active", "true");
    video.setAttribute("data-resux-placeholder-active", "true");
  }
}

function showManagedImagePlaceholder(target, failedSrc) {
  const placeholder = target.getAttribute("data-rx-placeholder-src");
  if (placeholder && shouldAssignMediaSource(target, placeholder) && !mediaUrlsEqual(placeholder, failedSrc, target)) {
    target.removeAttribute("srcset");
    target.removeAttribute("sizes");
    target.setAttribute("src", placeholder);
    target.setAttribute("data-rx-placeholder-active", "true");
    target.setAttribute("data-resux-placeholder-active", "true");
    return;
  }
  target.setAttribute("data-rx-placeholder-active", "true");
  target.setAttribute("data-resux-placeholder-active", "true");
}

function disablePictureSources(image) {
  const picture = image.closest ? image.closest("picture") : null;
  if (!picture || !picture.querySelectorAll) {
    return;
  }
  picture.setAttribute("data-resux-error", "true");
  picture.querySelectorAll("source").forEach((source) => {
    const srcset = source.getAttribute("srcset") || source.getAttribute("data-rx-lazy-srcset");
    if (srcset) {
      source.setAttribute("data-rx-failed-srcset", srcset);
    }
    source.removeAttribute("srcset");
    source.removeAttribute("sizes");
    source.removeAttribute("data-rx-lazy-srcset");
    source.removeAttribute("data-rx-lazy-sizes");
    source.removeAttribute("data-srcset");
  });
}

function clearManagedVideoSources(video) {
  if (typeof video.pause === "function") {
    try {
      video.pause();
    } catch {}
  }
  video.removeAttribute("src");
  video.removeAttribute("data-rx-lazy-src");
  video.removeAttribute("data-src");
  if (video.querySelectorAll) {
    video.querySelectorAll("source").forEach((source) => {
      const src = source.getAttribute("src") || source.getAttribute("data-rx-lazy-src");
      if (src) {
        source.setAttribute("data-rx-failed-src", src);
      }
      source.removeAttribute("src");
      source.removeAttribute("data-rx-lazy-src");
      source.removeAttribute("data-src");
    });
  }
}

function clearManagedPlaceholderState(target) {
  clearManagedPlaceholderStyle(target);
  const placeholderClass = target.getAttribute("data-rx-placeholder-class");
  if (placeholderClass && target.classList) {
    for (const token of placeholderClass.split(/\s+/).filter(Boolean)) {
      target.classList.remove(token);
    }
  }
  target.removeAttribute("data-rx-placeholder-active");
  target.removeAttribute("data-resux-placeholder-active");
}

// Trailing-run trim as a backward scan. The pattern it replaces is quadratic: not anchored at the start,
// so at every position the engine consumes the whole remaining run of semicolons and then fails the end
// anchor. The main runtime carries the same scan in part-03.ts, but this chunk ships separately and
// cannot import it.
function trimMediaTrailingSemicolons(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 59) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function clearManagedPlaceholderStyle(target) {
  const style = target && target.getAttribute ? target.getAttribute("style") : "";
  if (!style) {
    return;
  }
  const placeholderStyle = target.getAttribute("data-rx-placeholder-style") || "";
  const nextStyle = trimMediaTrailingSemicolons(
    style
      .replace(/background-image\s*:[^;]+;?/gi, "")
      .replace(/background-size\s*:[^;]+;?/gi, "")
      .replace(/background-position\s*:[^;]+;?/gi, "")
      .replace(/background-repeat\s*:[^;]+;?/gi, "")
      .split(";")
      .map((entry) => entry.trim())
      .filter((entry) => entry && !placeholderStyle.split(";").map((item) => item.trim()).filter(Boolean).includes(entry))
      .join("; ")
      .replace(/\s{2,}/g, " ")
      .trim(),
  );
  if (!nextStyle) {
    target.removeAttribute("style");
    return;
  }
  target.setAttribute("style", nextStyle);
}

function shouldAssignMediaSource(target, nextSrc) {
  if (!nextSrc || mediaSourceWasFailed(target, nextSrc)) {
    return false;
  }
  const current = getCurrentMediaUrl(target);
  if (current && mediaUrlsEqual(current, nextSrc, target)) {
    return false;
  }
  const attrSrc = target.getAttribute ? target.getAttribute("src") : "";
  if (attrSrc && mediaUrlsEqual(attrSrc, nextSrc, target)) {
    return false;
  }
  return true;
}

function getCurrentMediaUrl(target) {
  return String(target?.currentSrc || target?.getAttribute?.("src") || "");
}

function getCurrentVideoUrl(video) {
  const direct = String(video?.currentSrc || video?.getAttribute?.("src") || "");
  if (direct) {
    return direct;
  }
  const source = video?.querySelector ? video.querySelector("source[src], source[data-rx-lazy-src]") : null;
  return String(source?.getAttribute("src") || source?.getAttribute("data-rx-lazy-src") || "");
}

function markFailedMediaSource(target, src) {
  if (!target || !src) {
    return;
  }
  target.setAttribute("data-rx-failed-src", src);
  target.setAttribute("data-resux-failed-src", src);
  for (const candidate of mediaSourceCandidates(src)) {
    const normalized = normalizeMediaUrl(candidate, target);
    if (normalized) {
      failedMediaSources.add(normalized);
    }
  }
}

function markMediaErrorHandled(target) {
  target.setAttribute("data-rx-error-handled", "true");
  target.setAttribute("data-resux-error-handled", "true");
}

function mediaSourceWasFailed(target, src) {
  const failed = target?.getAttribute?.("data-rx-failed-src") || target?.getAttribute?.("data-resux-failed-src") || "";
  if (failed && src && mediaUrlsEqual(failed, src, target)) {
    return true;
  }
  return mediaSourceCandidates(src).some((candidate) => {
    const normalized = normalizeMediaUrl(candidate, target);
    return Boolean(normalized && failedMediaSources.has(normalized));
  });
}

function mediaSourceCandidates(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return [];
  }
  if (!raw.includes(",")) {
    return [raw.split(/\s+/)[0]].filter(Boolean);
  }
  return raw
    .split(",")
    .map((entry) => entry.trim().split(/\s+/)[0])
    .filter(Boolean);
}

function mediaUrlsEqual(left, right, target) {
  const normalizedLeft = normalizeMediaUrl(left, target);
  const normalizedRight = normalizeMediaUrl(right, target);
  return Boolean(normalizedLeft && normalizedRight && normalizedLeft === normalizedRight);
}

function normalizeMediaUrl(value, target) {
  const raw = String(value || "").trim();
  if (!raw) {
    return "";
  }
  try {
    const view = target?.ownerDocument?.defaultView || (typeof window !== "undefined" ? window : null);
    const base = view?.location?.href || (typeof location !== "undefined" ? location.href : "http://localhost/");
    return new URL(raw, base).href;
  } catch {
    return raw;
  }
}

function isManagedMediaConnected(target) {
  if (!target) {
    return false;
  }
  if (target.isConnected === true) {
    return true;
  }
  const root = target.ownerDocument && target.ownerDocument.documentElement;
  return Boolean(root && root.contains && root.contains(target));
}

function unobserveLazyImage(image) {
  const observer = lazyImageObserverByElement.get(image);
  if (observer) {
    observer.unobserve(image);
  }
  observedLazyImages.delete(image);
  lazyImageObserverByElement.delete(image);
  image.removeAttribute("data-rx-lazy-observed");
  image.removeAttribute("data-resux-observed");
}

function unobserveLazyVideo(video) {
  const observer = lazyVideoObserverByElement.get(video);
  if (observer) {
    observer.unobserve(video);
  }
  observedLazyVideos.delete(video);
  lazyVideoObserverByElement.delete(video);
  video.removeAttribute("data-rx-lazy-observed");
  video.removeAttribute("data-resux-observed");
}

function cleanupDetachedLazyMedia() {
  for (const image of Array.from(observedLazyImages)) {
    if (!isManagedMediaConnected(image)) {
      unobserveLazyImage(image);
    }
  }
  for (const video of Array.from(observedLazyVideos)) {
    if (!isManagedMediaConnected(video)) {
      unobserveLazyVideo(video);
    }
  }
  for (const shell of Array.from(managedVideoControlShells)) {
    if (!shell || !shell.isConnected) {
      const cleanup = managedVideoControlCleanupByShell.get(shell);
      if (typeof cleanup === "function") {
        try {
          cleanup();
        } catch {}
      }
      managedVideoControlCleanupByShell.delete(shell);
      managedVideoControlShells.delete(shell);
      managedVideoControlSyncByShell.delete(shell);
    }
  }
}

`;

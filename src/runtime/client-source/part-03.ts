// Client runtime source, part 3 of 9. Concatenated by getClientRuntimeSource() in ../index.ts.
export const clientRuntimePart03 = String.raw`
function toRef(object, key, defaultValue) {
  const value = object[key];
  return isRef(value) ? value : new __rxObjectRef(object, key, defaultValue);
}

function toRefs(object) {
  const output = Array.isArray(object) ? new Array(object.length) : {};
  for (const key of Object.keys(object)) {
    output[key] = toRef(object, key);
  }
  return output;
}

function computed(getterOrOptions) {
  const getter = typeof getterOrOptions === "function"
    ? getterOrOptions
    : getterOrOptions.get;
  const setter = typeof getterOrOptions === "function"
    ? undefined
    : getterOrOptions.set;
  const dep = new Set();
  let dirty = true;
  let value;
  const runner = effect(getter, {
    lazy: true,
    scheduler: () => {
      if (!dirty) {
        dirty = true;
        __rxTriggerEffects(dep);
      }
    }
  });

  return {
    __v_isRef: true,
    __v_isReadonly: true,
    get value() {
      if (__rxShouldTrack && __rxActiveEffect && !dep.has(__rxActiveEffect)) {
        dep.add(__rxActiveEffect);
        __rxActiveEffect.deps.push(dep);
      }
      if (dirty) {
        dirty = false;
        value = runner();
      }
      return value;
    },
    set value(newValue) {
      if (setter) {
        setter(newValue);
      }
    }
  };
}

const __rxInitialWatchValue = Symbol("initial-watch-value");

function watch(source, callback, options = {}) {
  return __rxDoWatch(source, callback, options);
}

function watchEffect(effectFn, options = {}) {
  return __rxDoWatch(effectFn, null, options);
}

function __rxDoWatch(source, callback, options) {
  const deep = options.deep === true
    || (callback !== null && __rxContainsReactiveSource(source));
  const immediate = options.immediate === true;
  const flush = options.flush ?? "post";
  let cleanup;
  const onCleanup = (fn) => {
    cleanup = fn;
  };

  let getter;
  if (callback === null) {
    getter = () => {
      if (cleanup) {
        cleanup();
        cleanup = undefined;
      }
      source(onCleanup);
    };
  } else {
    getter = () => __rxResolveWatchSource(source);
  }

  if (deep) {
    const baseGetter = getter;
    getter = () => __rxTraverse(baseGetter());
  }

  let oldValue = __rxInitialWatchValue;
  let stopped = false;

  const job = () => {
    if (stopped) {
      return;
    }

    if (callback === null) {
      runner();
      return;
    }
    const newValue = runner();
    if (deep || oldValue === __rxInitialWatchValue || __rxHasChanged(newValue, oldValue)) {
      if (cleanup) {
        cleanup();
        cleanup = undefined;
      }
      callback(newValue, oldValue === __rxInitialWatchValue ? undefined : oldValue, onCleanup);
      oldValue = newValue;
    }
  };

  const scheduler = flush === "sync"
    ? job
    : () => __rxQueuePostFlushCb(job);

  const runner = effect(getter, {
    scheduler,
    lazy: callback !== null
  });

  if (callback) {
    if (immediate) {
      job();
    } else {
      oldValue = runner();
    }
  }

  return () => {
    if (stopped) {
      return;
    }
    stopped = true;
    if (cleanup) {
      cleanup();
      cleanup = undefined;
    }
    runner.effect.stop();
  };
}

function __rxResolveWatchSource(source) {
  if (Array.isArray(source)) {
    return source.map((entry) => __rxResolveWatchEntry(entry));
  }
  return __rxResolveWatchEntry(source);
}

function __rxResolveWatchEntry(source) {
  if (isRef(source)) {
    return source.value;
  }
  if (isReactive(source)) {
    return source;
  }
  if (typeof source === "function") {
    return source();
  }
  return source;
}

function __rxContainsReactiveSource(source) {
  if (isReactive(source)) {
    return true;
  }
  return Array.isArray(source) && source.some((entry) => isReactive(entry));
}

function __rxTraverse(value, seen = new Set()) {
  if (!__rxIsObject(value) || seen.has(value)) {
    return value;
  }
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor?.enumerable) {
      __rxTraverse(value[key], seen);
    }
  }
  return value;
}

export function defineResuxPlugin(plugin) {
  return plugin;
}

export function defineResuxRouteMiddleware(middleware) {
  return middleware;
}

export function defineClientRouteRedirect(to, options = {}) {
  return {
    type: "redirect",
    to,
    statusCode: options.statusCode,
    ...(options.replace === undefined ? {} : { replace: options.replace }),
    ...(options.viewTransition === undefined ? {} : { viewTransition: options.viewTransition })
  };
}

export function defineClientRouteAbort(message, options = {}) {
  return {
    type: "abort",
    message,
    statusCode: options.statusCode
  };
}

export function useResuxApp() {
  return getClientResuxApp();
}

export function useResuxImage() {
  const app = getClientResuxApp();
  return createClientImageBuilder(app.route, app.$config);
}

let clientNoPrefixLocaleRef = null;

function readClientI18nConfig() {
  return normalizeClientI18nConfig(getClientResuxApp().$config);
}

function normalizeClientI18nConfig(runtimeConfig) {
  const raw = runtimeConfig?.public?.i18n;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.locales) || raw.locales.length === 0) {
    return null;
  }
  const locales = raw.locales
    .map((entry) => ({
      code: String(entry?.code || "").trim().toLowerCase(),
      name: typeof entry?.name === "string" ? entry.name : undefined,
      dir: entry?.dir === "rtl" ? "rtl" : "ltr"
    }))
    .filter((entry) => entry.code);
  if (!locales.length) return null;
  const defaultLocale = locales.some((entry) => entry.code === String(raw.defaultLocale || "").toLowerCase())
    ? String(raw.defaultLocale).toLowerCase()
    : locales[0].code;
  const fallbackLocale = locales.some((entry) => entry.code === String(raw.fallbackLocale || "").toLowerCase())
    ? String(raw.fallbackLocale).toLowerCase()
    : defaultLocale;
  const strategy = raw.strategy === "prefix" || raw.strategy === "no_prefix"
    ? raw.strategy
    : "prefix_except_default";
  return { locales, defaultLocale, fallbackLocale, strategy, messages: raw.messages || {} };
}

function splitClientI18nTarget(to) {
  // The argument is a path, not a URL: new URL() reads a leading "//" as an authority, so "//about" arrived as
  // host "about" with pathname "/" and the link pointed at the locale root instead of the page. The server splits the
  // same argument as text (splitPathSuffix in src/i18n/shared.ts), so the client does too.
  const value = String(to || "/");
  const hashAt = value.indexOf("#");
  const withoutHash = hashAt < 0 ? value : value.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : value.slice(hashAt);
  const queryAt = withoutHash.indexOf("?");
  const pathname = queryAt < 0 ? withoutHash : withoutHash.slice(0, queryAt);
  const search = queryAt < 0 ? "" : withoutHash.slice(queryAt);
  const withLeadingSlash = pathname === "" ? "/" : pathname.startsWith("/") ? pathname : "/" + pathname;
  return { pathname: withLeadingSlash, search, hash };
}

// Trailing-slash trim as a backward scan. The pattern it replaces is quadratic on a long run of slashes, and the
// input here is location.pathname, which the browser hands over raw. The server keeps the same helper in
// src/core/text.ts.
function trimClientTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

// Trailing-semicolon scan: the pattern it replaces was quadratic on a long run because it was not start-anchored.
function trimClientTrailingSemicolons(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 59) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

// Same result as the old end-anchored optional-semicolon pattern: trimEnd strips exactly the set \s matched.
function trimClientTrailingSemicolonAndSpace(value) {
  const trimmed = value.trimEnd();
  const end = trimmed.length > 0 && trimmed.charCodeAt(trimmed.length - 1) === 59 ? trimmed.length - 1 : trimmed.length;
  return end === value.length ? value : trimmed.slice(0, end);
}

function clientI18nLogicalPath(pathname, config) {
  const normalized = pathname === "/" ? "/" : trimClientTrailingSlashes(pathname) || "/";
  // The path is split on its slashes without dropping the empty ones: a doubled slash is part of the path the server
  // keeps (resolveI18nRoute builds the same remainder from the same split), and filtering them made the client answer
  // /ar/about where the server answers /ar//about for the same input.
  const parts = normalized.split("/");
  const first = parts[1]?.toLowerCase();
  const locale = config.locales.find((entry) => entry.code === first);
  if (!locale || config.strategy === "no_prefix") return normalized;
  const rest = parts.slice(2).join("/");
  return rest ? "/" + rest : "/";
}

function resolveClientI18nLocaleCode(config, routePath) {
  if (config.strategy === "no_prefix") {
    clientNoPrefixLocaleRef ||= ref(config.defaultLocale);
    return clientNoPrefixLocaleRef.value;
  }
  const { pathname } = splitClientI18nTarget(routePath || getClientResuxApp().route?.path || "/");
  const first = pathname.split("/").filter(Boolean)[0]?.toLowerCase();
  return config.locales.some((entry) => entry.code === first) ? first : config.defaultLocale;
}

function readClientTranslation(messages, localeCode, key) {
  const forbidden = new Set(["__proto__", "prototype", "constructor"]);
  let current = messages?.[localeCode];
  for (const part of String(key || "").split(".")) {
    if (!part || forbidden.has(part) || !current || typeof current !== "object" || !Object.prototype.hasOwnProperty.call(current, part)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function interpolateClientTranslation(value, params = {}) {
  if (typeof value !== "string") return value;
  return value.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key) => {
    const param = params[key];
    if (param === undefined || param === null) return match;
    return String(param);
  });
}

function buildClientLocalePath(to, localeCode, config) {
  const requested = config.locales.find((entry) => entry.code === String(localeCode || "").trim().toLowerCase());
  // An unconfigured code is ignored rather than turned into a path the site does not serve: the server's
  // buildLocalePath falls back to the default locale, and the client has to answer the same, or the SSR HTML and the
  // hydrated client build different URLs for the same call. docs/reference/i18n.md says so under setLocale().
  const targetLocale = requested
    || config.locales.find((entry) => entry.code === config.defaultLocale)
    || config.locales[0];
  if (!targetLocale) return String(to || "/");
  const { pathname, search, hash } = splitClientI18nTarget(to);
  const logical = clientI18nLogicalPath(pathname, config);
  let localized = logical;
  if (config.strategy === "prefix" || (config.strategy === "prefix_except_default" && targetLocale.code !== config.defaultLocale)) {
    localized = logical === "/" ? "/" + targetLocale.code : "/" + targetLocale.code + logical;
  }
  return localized + search + hash;
}

let warnedMissingClientI18nModule = false;
function warnMissingClientI18nModuleOnce() {
  if (warnedMissingClientI18nModule) return;
  warnedMissingClientI18nModule = true;
  console.warn("[resux] useI18n() ran without the i18n module registered: the locale stays at the default, t() returns the key, and setLocale() does nothing. Add modules: ['resuxjs/i18n'] to resux.config.ts to enable it.");
}

function useClientI18n(routeOverride) {
  const config = readClientI18nConfig();
  if (!config) {
    warnMissingClientI18nModuleOnce();
    return {
      locale: ref("en"), dir: ref("ltr"), locales: [], defaultLocale: "en", fallbackLocale: "en", strategy: "prefix_except_default",
      t: (key) => key, tm: (key) => key, resolveLocalized: (value) => value,
      localePath: (to) => to, switchLocalePath: (_locale, to) => to || getClientResuxApp().route?.path || "/", setLocale: () => {}
    };
  }
  const routePath = getClientResuxApp().route?.path || routeOverride?.path || (typeof location !== "undefined" ? location.pathname + location.search + location.hash : "/");
  const locale = computed(() => {
    getClientRouteRevision().value;
    return resolveClientI18nLocaleCode(config, getClientResuxApp().route?.path || routePath);
  });
  const dir = computed(() => config.locales.find((entry) => entry.code === locale.value)?.dir || "ltr");
  const t = (key, params = {}) => {
    const value = readClientTranslation(config.messages, locale.value, key) ?? readClientTranslation(config.messages, config.fallbackLocale, key);
    if (typeof value === "string") return interpolateClientTranslation(value, params);
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return String(key);
  };
  const tm = (key) => readClientTranslation(config.messages, locale.value, key) ?? readClientTranslation(config.messages, config.fallbackLocale, key) ?? key;
  return {
    locale, dir, locales: config.locales, defaultLocale: config.defaultLocale, fallbackLocale: config.fallbackLocale, strategy: config.strategy, t, tm,
    resolveLocalized(value) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value == null ? null : String(value);
      return value[locale.value] ?? value[config.fallbackLocale] ?? value[config.defaultLocale] ?? null;
    },
    localePath(to, localeCode = locale.value) { return buildClientLocalePath(to, localeCode, config); },
    switchLocalePath(localeCode, to) {
      const current = to || (typeof location !== "undefined" ? location.pathname + location.search + location.hash : routePath);
      return buildClientLocalePath(current, localeCode, config);
    },
    setLocale(localeCode, to) {
      const targetLocale = config.locales.find((entry) => entry.code === String(localeCode || "").toLowerCase());
      if (!targetLocale) return;
      if (config.strategy === "no_prefix") {
        clientNoPrefixLocaleRef ||= ref(config.defaultLocale);
        clientNoPrefixLocaleRef.value = targetLocale.code;
        if (typeof document !== "undefined") {
          document.documentElement?.setAttribute("lang", targetLocale.code);
          document.documentElement?.setAttribute("dir", targetLocale.dir);
        }
        return;
      }
      const current = to || (typeof location !== "undefined" ? location.pathname + location.search + location.hash : routePath);
      return createClientRouter().push(buildClientLocalePath(current, targetLocale.code, config));
    }
  };
}

function getClientResuxApp(routeOverride) {
  const payload = globalThis.__RESUX__ ?? {
    route: routeOverride ?? { path: "/", params: {}, query: {} },
    scopes: {},
    globalState: {},
    modules: {},
    config: { public: {} }
  };
  const route = payload.route ?? routeOverride ?? { path: "/", params: {}, query: {} };
  const config = payload.config ?? { public: {} };
  let app = globalThis.__RESUX_APP__;

  if (!app) {
    app = {
      route,
      payload,
      $config: config,
      provides: clientProvides,
      provide(key, value) {
        clientProvides[key] = value;
        this["$" + key] = value;
      },
      vueApp: {
        component(name, component) {
          return component;
        },
        directive(name, directive) {
          return directive;
        },
        use(plugin, ...options) {
          return this;
        },
        mixin(mixin) {
          return this;
        },
        provide(key, value) {
          return this;
        },
        config: {
          globalProperties: {}
        }
      }
    };
    for (const [key, value] of Object.entries(clientProvides)) {
      app["$" + key] = value;
    }
    globalThis.__RESUX_APP__ = app;
  } else {
    const previousRoutePath = app.route?.path;
    app.route = route;
    app.payload = payload;
    app.$config = config;
    app.provides = clientProvides;
    if (previousRoutePath !== route?.path) {
      getClientRouteRevision().value += 1;
    }
  }

  return app;
}

function createClientImageBuilder(route, runtimeConfig) {
  return (src, options = {}) => {
    const normalizedSrc = normalizeClientImageSource(src, route);
    const imageConfig = readClientImageConfig(runtimeConfig);
    const providerName = String(options.provider || imageConfig.provider || "resux").trim().toLowerCase();
    const providerConfig = imageConfig.providers[providerName] || {};
    const baseURL = providerConfig.baseURL || (providerName === "vercel" ? "/_vercel/image" : "/__resux/image");
    const cacheOption = normalizeClientImageCacheValue(options.cache ?? imageConfig.cache);
    const modifiers = {
      ...(providerConfig.modifiers || {}),
      ...(Number.isFinite(imageConfig.quality) ? { quality: Math.round(imageConfig.quality) } : {}),
      ...(typeof imageConfig.format === "string" ? { format: imageConfig.format } : {}),
      ...(options.modifiers || {}),
      ...(Number.isFinite(options.width) ? { width: Math.round(options.width) } : {}),
      ...(Number.isFinite(options.height) ? { height: Math.round(options.height) } : {}),
      ...(Number.isFinite(options.quality) ? { quality: Math.round(options.quality) } : {}),
      ...(typeof options.fit === "string" ? { fit: options.fit } : {}),
      ...(typeof options.format === "string" ? { format: options.format } : {})
    };
    const normalizedFormat = normalizeClientImageOutputFormat(
      typeof modifiers.format === "string" ? modifiers.format : undefined
    );

    if (baseURL.includes("{src}")) {
      let resolved = baseURL.replaceAll("{src}", encodeURIComponent(normalizedSrc));
      for (const [key, value] of Object.entries(modifiers)) {
        resolved = resolved.replaceAll("{" + key + "}", encodeURIComponent(String(value)));
      }
      return resolved;
    }

    const query = new URLSearchParams();
    const sourceDescriptor = providerName === "vercel"
      ? { publicSource: normalizedSrc }
      : rewriteClientImageSourceForDisplayFormat(normalizedSrc, normalizedFormat);
    const useGeneratedCache = providerName === "resux" && typeof cacheOption === "string" && cacheOption.length > 0;

    if (providerName === "vercel") {
      query.set("url", normalizedSrc);
    } else {
      query.set("src", sourceDescriptor.publicSource);
      if (sourceDescriptor.originalSource) {
        query.set("original", sourceDescriptor.originalSource);
      }
    }

    const width = Number(modifiers.width);
    const height = Number(modifiers.height);
    const quality = Number(modifiers.quality);
    if (Number.isFinite(width) && width > 0) query.set("w", String(Math.round(width)));
    if (Number.isFinite(height) && height > 0) query.set("h", String(Math.round(height)));
    if (Number.isFinite(quality) && quality > 0) query.set("q", String(Math.round(quality)));
    if (typeof modifiers.fit === "string" && modifiers.fit) query.set("fit", modifiers.fit);
    if (normalizedFormat) {
      query.set("f", normalizedFormat);
    } else if (typeof modifiers.format === "string" && modifiers.format) {
      query.set("f", modifiers.format);
    }

    for (const [key, value] of Object.entries(modifiers)) {
      if (["width", "height", "quality", "fit", "format"].includes(key)) continue;
      if (value === undefined || value === null || value === false) continue;
      query.set(key, String(value));
    }

    if (useGeneratedCache) {
      query.set("cache", cacheOption);
      const generatedPath = createClientGeneratedImageRoutePath(
        sourceDescriptor.publicSource,
        sourceDescriptor.originalSource,
        normalizedFormat,
        modifiers,
      );
      const queryString = query.toString();
      return queryString ? generatedPath + "?" + queryString : generatedPath;
    }

    const separator = baseURL.includes("?") ? "&" : "?";
    return query.toString() ? baseURL + separator + query.toString() : baseURL;
  };
}

function normalizeClientImageCacheValue(value) {
  if (value === undefined || value === null || value === false) {
    return undefined;
  }
  if (value === true) {
    return "1d";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      return undefined;
    }
    return String(Math.round(value));
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (!normalized || normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
      return "1d";
    }
    if (normalized === "false" || normalized === "0" || normalized === "off" || normalized === "no") {
      return undefined;
    }
    return normalized;
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    for (const key of ["maxAge", "expiresIn", "ttl"]) {
      const normalized = normalizeClientImageCacheValue(value[key]);
      if (normalized) {
        return normalized;
      }
    }
  }
  return undefined;
}

function createClientGeneratedImageRoutePath(source, originalSource, normalizedFormat, modifiers) {
  const extension =
    normalizedFormat
    || inferClientImageExtensionFromSource(source)
    || inferClientImageExtensionFromSource(originalSource)
    || "bin";
  const signature = createClientImageTransformSignature(source, originalSource, normalizedFormat, modifiers);
  const digest = hashClientImageSignature(signature);
  return "/_resux/generated/images/" + digest + "." + extension;
}

function createClientImageTransformSignature(source, originalSource, normalizedFormat, modifiers) {
  const entries = ["src=" + source];
  if (originalSource) {
    entries.push("original=" + originalSource);
  }

  const width = Number(modifiers.width);
  if (Number.isFinite(width) && width > 0) {
    entries.push("w=" + Math.round(width));
  }
  const height = Number(modifiers.height);
  if (Number.isFinite(height) && height > 0) {
    entries.push("h=" + Math.round(height));
  }
  if (typeof modifiers.fit === "string" && modifiers.fit) {
    entries.push("fit=" + modifiers.fit);
  }
  if (normalizedFormat) {
    entries.push("f=" + normalizedFormat);
  }
  const quality = Number(modifiers.quality);
  if (Number.isFinite(quality) && quality > 0) {
    entries.push("q=" + Math.round(quality));
  }

  const extraKeys = Object.keys(modifiers)
    .filter((key) => !["width", "height", "quality", "fit", "format", "cache"].includes(key))
    .sort(compareCodeUnits);
  for (const key of extraKeys) {
    const value = modifiers[key];
    if (value === undefined || value === null || value === false) {
      continue;
    }
    entries.push(key + "=" + String(value));
  }

  return entries.join("&");
}

function hashClientImageSignature(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function inferClientImageExtensionFromSource(value) {
  if (!value) {
    return undefined;
  }

  const trimmed = String(value).trim();
  if (!trimmed) {
    return undefined;
  }

  if (trimmed.startsWith("data:")) {
    const mimeMatch = /^data:image\/([a-zA-Z0-9.+-]+);/i.exec(trimmed);
    if (!mimeMatch) {
      return undefined;
    }
    const normalized = mimeMatch[1].toLowerCase();
    return normalized === "jpg" ? "jpeg" : normalized;
  }

  const withoutQuery = trimmed.split(/[?#]/)[0];
  const dotIndex = withoutQuery.lastIndexOf(".");
  if (dotIndex < 0) {
    return undefined;
  }
  const extension = withoutQuery.slice(dotIndex + 1).toLowerCase();
  if (!extension) {
    return undefined;
  }
  return extension === "jpg" ? "jpeg" : extension;
}

function normalizeClientImageOutputFormat(value) {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  return normalized === "jpg" ? "jpeg" : normalized;
}

function rewriteClientImageSourceForDisplayFormat(src, normalizedFormat) {
  if (!normalizedFormat) {
    return { publicSource: src };
  }

  if (src.startsWith("data:") || src.startsWith("blob:")) {
    return { publicSource: src };
  }

  if (src.startsWith("http://") || src.startsWith("https://")) {
    try {
      const sourceUrl = new URL(src);
      const rewrittenPathname = rewriteClientImagePathExtension(sourceUrl.pathname, normalizedFormat);
      if (rewrittenPathname === sourceUrl.pathname) {
        return { publicSource: src };
      }
      sourceUrl.pathname = rewrittenPathname;
      return { publicSource: sourceUrl.toString(), originalSource: src };
    } catch {
      return { publicSource: src };
    }
  }

  const [pathPart, suffix = ""] = src.split(/(?=[?#])/);
  const rewrittenPath = rewriteClientImagePathExtension(pathPart, normalizedFormat);
  if (rewrittenPath === pathPart) {
    return { publicSource: src };
  }

  return { publicSource: rewrittenPath + suffix, originalSource: src };
}

function rewriteClientImagePathExtension(pathname, extension) {
  if (!pathname) {
    return pathname;
  }
  const normalizedExtension = extension.startsWith(".")
    ? extension.slice(1)
    : extension;
  const lastSlash = pathname.lastIndexOf("/");
  const lastDot = pathname.lastIndexOf(".");
  if (lastDot > lastSlash) {
    return pathname.slice(0, lastDot + 1) + normalizedExtension;
  }
  return pathname + "." + normalizedExtension;
}

function normalizeClientImageSource(src, route) {
  const value = String(src || "").trim();
  if (!value) return "";
  if (value.startsWith("http://") || value.startsWith("https://") || value.startsWith("data:") || value.startsWith("blob:") || value.startsWith("file:")) {
    return value;
  }
  if (value.startsWith("/")) return value;
  const basePath = route && typeof route.path === "string" && route.path.startsWith("/") ? route.path : "/";
  const directory = basePath.endsWith("/") ? basePath : basePath.slice(0, Math.max(basePath.lastIndexOf("/") + 1, 1));
  const resolved = new URL(value, "https://resux.local" + directory);
  return resolved.pathname + resolved.search + resolved.hash;
}

function readClientImageConfig(runtimeConfig) {
  const config = runtimeConfig && runtimeConfig.public ? runtimeConfig.public : {};
  const image = config.image || config.resuxImage || {};
  if (!image || typeof image !== "object" || Array.isArray(image)) {
    return { providers: {} };
  }
  const providers = image.providers && typeof image.providers === "object" && !Array.isArray(image.providers)
    ? image.providers
    : {};
  const densities = Array.isArray(image.densities)
    ? image.densities.map((entry) => Number(entry)).filter((entry) => Number.isFinite(entry) && entry > 0).map((entry) => Math.round(entry))
    : undefined;
  return {
    provider: typeof image.provider === "string" ? image.provider : undefined,
    quality: Number.isFinite(image.quality)
      ? Math.min(100, Math.max(1, Math.round(Number(image.quality) || 1)))
      : undefined,
    format: typeof image.format === "string" ? image.format : undefined,
    cache: normalizeClientImageCacheValue(image.cache),
    densities: densities && densities.length ? densities : undefined,
    providers
  };
}

async function ensureClientPlugins(payload) {
  if (!payload || !Array.isArray(payload.plugins)) {
    return;
  }
  const app = getClientResuxApp(payload.route);

  for (const entry of payload.plugins) {
    if (!entry || entry.mode === "server" || typeof entry.id !== "string" || typeof entry.src !== "string") {
      continue;
    }
    if (clientPluginIds.has(entry.id)) {
      continue;
    }
    const imported = await import(/* @vite-ignore */ entry.src);
    const plugin = imported?.default ?? imported;
    if (typeof plugin === "function") {
      await plugin(app);
      getClientResuxApp(payload.route);
    }
    clientPluginIds.add(entry.id);
  }
}

async function ensureClientMiddleware(payload) {
  if (!payload || !Array.isArray(payload.middleware)) {
    return;
  }

  for (const entry of payload.middleware) {
    if (!entry || entry.mode !== "client" || typeof entry.id !== "string" || typeof entry.src !== "string") {
      continue;
    }
    if (clientMiddlewareById.has(entry.id)) {
      continue;
    }
    const imported = await import(/* @vite-ignore */ entry.src);
    const handler = imported?.default ?? imported;
    if (typeof handler === "function") {
      clientMiddlewareById.set(entry.id, {
        id: entry.id,
        name: String(entry.name ?? ""),
        global: Boolean(entry.global),
        handler
      });
    }
  }
}

function normalizeMiddlewareNames(value) {
  if (!value) {
    return [];
  }
  return (Array.isArray(value) ? value : [value]).map((name) => String(name));
}

function normalizeClientMiddlewareResult(result) {
  if (result === undefined || result === null) {
    return null;
  }
  if (result === false) {
    // An abort is answered by the error page, which fills an empty message from the status code's reason phrase - the
    // same rule a server-rendered abort gets (serveErrorDocument). Inventing a sentence here is what made the browser
    // say "Navigation aborted" where the server said "Forbidden".
    return { type: "abort", statusCode: 403, message: "" };
  }
  if (typeof result === "string") {
    return { type: "redirect", to: result, statusCode: 302 };
  }
  if (result.type === "redirect") {
    return {
      type: "redirect",
      to: result.to,
      statusCode: result.statusCode ?? 302,
      ...(typeof result.replace === "boolean" ? { replace: result.replace } : {}),
      ...(typeof result.viewTransition === "boolean" ? { viewTransition: result.viewTransition } : {})
    };
  }
  if (result.type === "abort") {
    return {
      type: "abort",
      message: result.message ?? "",
      statusCode: result.statusCode ?? 403
    };
  }
  if (typeof result.redirect === "string") {
    return { type: "redirect", to: result.redirect, statusCode: 302 };
  }
  if (result.redirect && typeof result.redirect === "object" && typeof result.redirect.to === "string") {
    return {
      type: "redirect",
      to: result.redirect.to,
      statusCode: result.redirect.statusCode ?? 302,
      ...(typeof result.redirect.replace === "boolean" ? { replace: result.redirect.replace } : {}),
      ...(typeof result.redirect.viewTransition === "boolean" ? { viewTransition: result.redirect.viewTransition } : {})
    };
  }
  return null;
}

async function runClientRouteMiddleware(payload, fromRoute) {
  await ensureClientMiddleware(payload);
  const toRoute = payload?.route ?? fromRoute ?? { path: "/", params: {}, query: {} };
  const from = fromRoute ?? { path: "", params: {}, query: {} };
  const selected = selectClientRouteMiddleware(
    [...clientMiddlewareById.values()],
    normalizeMiddlewareNames(payload?.pageMeta?.middleware)
  );

  for (const entry of selected) {
    const result = await entry.handler(toRoute, from);
    const normalized = normalizeClientMiddlewareResult(result);
    if (normalized) {
      return normalized;
    }
  }

  return null;
}

// The middleware a navigation runs, in order: the globals, then the ones the page names. A middleware that is global and
// also named on the page, or named twice, is one middleware - the server's runRouteMiddleware puts the same selection
// through a seen set - and without that the browser runs its handler a second time where a server render runs it once.
function selectClientRouteMiddleware(allEntries, names) {
  const selected = [
    ...allEntries.filter((entry) => entry.global),
    ...names
      .map((name) => allEntries.find((entry) => entry.name === name))
      .filter(Boolean)
  ];
  const seen = new Set();
  const unique = [];
  for (const entry of selected) {
    if (seen.has(entry.id)) {
      continue;
    }
    seen.add(entry.id);
    unique.push(entry);
  }
  return unique;
}


function useClientGlobalState(key, factory) {
  const normalizedKey = String(key || "").trim();
  if (!normalizedKey) {
    throw new Error("useGlobalState(key) requires a non-empty key.");
  }

  if (!globalStateRefs.has(normalizedKey)) {
    const payload = globalThis.__RESUX__;
    const snapshot = payload && payload.globalState ? payload.globalState : Object.create(null);
    const hasValue = Object.prototype.hasOwnProperty.call(snapshot, normalizedKey);
    const value = hasValue ? snapshot[normalizedKey] : (typeof factory === "function" ? factory() : undefined);
    const label = 'useGlobalState("' + normalizedKey + '")';
    const serializedValue = cloneJsonSerializable(value, label);
    const stateRef = ref(value);
    globalStateSnapshots.set(normalizedKey, serializedValue);

    watch(stateRef, () => {
      try {
        const nextSnapshot = cloneJsonSerializable(stateRef.value, label);
        globalStateSnapshots.set(normalizedKey, nextSnapshot);
        const currentPayload = globalThis.__RESUX__;
        if (currentPayload) {
          currentPayload.globalState ||= Object.create(null);
          setSerializableRecordValue(currentPayload.globalState, normalizedKey, nextSnapshot);
        }
        queueGlobalStateRefresh(normalizedKey);
      } catch (error) {
        console.error("[resux:global-state] Reverting a non-serializable assignment for " + normalizedKey + ".", error);
        if (globalStateSnapshots.has(normalizedKey)) {
          stateRef.value = cloneJsonSerializable(globalStateSnapshots.get(normalizedKey), label);
        }
      }
    }, { flush: "post", deep: true });

    globalStateRefs.set(normalizedKey, stateRef);
  }

  return globalStateRefs.get(normalizedKey);
}

function serializeClientGlobalState() {
  const output = Object.create(null);
  for (const [key, stateRef] of globalStateRefs.entries()) {
    const label = 'useGlobalState("' + key + '")';
    try {
      const snapshot = cloneJsonSerializable(stateRef.value, label);
      globalStateSnapshots.set(key, snapshot);
      setSerializableRecordValue(output, key, snapshot);
    } catch (error) {
      console.error("[resux:global-state] Reverting a non-serializable assignment for " + key + ".", error);
      if (!globalStateSnapshots.has(key)) {
        continue;
      }
      const snapshot = cloneJsonSerializable(globalStateSnapshots.get(key), label);
      stateRef.value = cloneJsonSerializable(snapshot, label);
      setSerializableRecordValue(output, key, snapshot);
    }
  }
  return output;
}

function mergeClientGlobalState(payload) {
  if (!payload) {
    return payload;
  }
  const merged = Object.create(null);
  for (const [key, value] of Object.entries(payload.globalState || {})) {
    setSerializableRecordValue(merged, key, value);
  }
  for (const [key, value] of Object.entries(serializeClientGlobalState())) {
    setSerializableRecordValue(merged, key, value);
  }
  payload.globalState = merged;
  return payload;
}

// A scope whose createScope is running but whose record is not in scopeCache yet. A mount callback that writes a
// global-state key queues a refresh, and without this the refresh finds the scope uncached, reads that as "never
// mounted", and creates it a second time: setup and onMounted run again, which writes again. The keys a skipped
// scope needed are re-queued when the last mount in flight settles, so no refresh is lost.
const scopesMounting = new Set();
// Keys parked while a scope is mounting. Parking is a re-queue, not a block: a refresh that meets a mounting scope
// skips that scope and every mounted scope reading the key still shows the write in the same pass, through the ref it
// already holds, so a write made from inside a mount reaches the readers around it immediately. The parked keys are
// re-added when the last mount in flight returns, and that is the pass in which the scope that made the write shows
// the value itself - measured: a page scope that wrote at 20ms into a 300ms mount showed the value after the mount
// returned, not during it, because its own bindings are wired when the mount finishes.
//
// What this buys is one setup instead of two for the scope that writes: the refresh no longer resumes the scope it is
// already inside.
//
// The one cost left is pre-existing and narrow. The pass resumes the not-yet-resumed scopes in payload order, awaiting
// each one, so a scope whose setup never settles holds up the scopes behind it in that same update, and they resume on
// the next global-state change instead. Before this fix those scopes did not resume at all - the second pass re-entered
// the hung scope and the reader never came back - so this improves the case without removing the wait. Removing it
// means resuming those scopes without awaiting each one, or parking per scope rather than collecting keys for the
// mounting scope's own pass; both are changes of their own, not details of this fix.
const deferredGlobalStateKeys = new Set();

// The mark is taken and released around the await itself, never by a helper that awaits a callback: the record reaches
// scopeCache only after createScope returns, and a queued global-state refresh runs on a microtask, so one extra await
// hop between releasing the mark and caching the record lets that refresh see an uncached, unmounted-looking scope and
// create it a second time - the exact defect this fixes, measured as setups=2.
function beginScopeMount(scopeId) {
  scopesMounting.add(scopeId);
}

function endScopeMount(scopeId) {
  scopesMounting.delete(scopeId);
  if (scopesMounting.size > 0 || deferredGlobalStateKeys.size === 0) {
    return;
  }
  const keys = [...deferredGlobalStateKeys];
  deferredGlobalStateKeys.clear();
  for (const key of keys) {
    queueGlobalStateRefresh(key);
  }
}

function deferGlobalStateRefresh(changedKeys) {
  for (const key of changedKeys) {
    deferredGlobalStateKeys.add(key);
  }
}

function queueGlobalStateRefresh(key) {
  dirtyGlobalStateKeys.add(key);
  if (globalStateRefreshQueued) {
    return;
  }
  globalStateRefreshQueued = true;
  queueMicrotask(() => {
    globalStateRefreshQueued = false;
    const changedKeys = new Set(dirtyGlobalStateKeys);
    dirtyGlobalStateKeys.clear();
    void refreshScopesForGlobalState(changedKeys);
  });
}

async function refreshScopesForGlobalState(changedKeys) {
  const payload = globalThis.__RESUX__;
  if (!payload || !payload.scopes || !payload.modules || changedKeys.size === 0) {
    return;
  }

  const affectedScopes = [...scopeCache.entries()].filter(([scopeId]) => {
    const serializedScope = payload.scopes[scopeId];
    if (!serializedScope) {
      return false;
    }
    // Mounting, not mounted: its own mount callbacks are still running, so refreshing it here would create a second
    // record for a scope that already exists. endScopeMount re-queues the keys when the mount settles.
    if (scopesMounting.has(scopeId)) {
      return false;
    }
    const keys = Array.isArray(serializedScope.globalStateKeys) ? serializedScope.globalStateKeys : [];
    return keys.some((key) => changedKeys.has(key));
  });

  // Scopes that never ran a handler (a layout that only reads the key) are not resumed yet. Resume them
  // here so their bindings refresh too, as the docs promise for every scope that reads the key.
  for (const [scopeId, serializedScope] of Object.entries(payload.scopes)) {
    if (!serializedScope || scopeCache.has(scopeId)) {
      continue;
    }
    if (scopesMounting.has(scopeId)) {
      deferGlobalStateRefresh(changedKeys);
      continue;
    }
    const keys = Array.isArray(serializedScope.globalStateKeys) ? serializedScope.globalStateKeys : [];
    if (!keys.some((key) => changedKeys.has(key))) {
      continue;
    }
    try {
      const component = await importComponent(serializedScope.moduleId, payload.modules, devImportRevision).catch(() => null);
      // A navigation during that import replaces the payload and the page's DOM. Block ids are only unique inside
      // their scope, so a scope created for the page that left would render into the page that arrived.
      if (!component || globalThis.__RESUX__ !== payload) {
        continue;
      }
      beginScopeMount(scopeId);
      let record;
      try {
        record = await component.createScope(serializedScope, payload.route);
      } finally {
        endScopeMount(scopeId);
      }
      // The script can await, and a navigation during it replaces the payload: the record belongs to the page that
      // left, so it must not become the new page's scope either.
      //
      // This is load-bearing, not defensive. Scope ids restart at s0 for every page, so the departed page's s3 and the
      // arrived page's s3 are the same key in scopeCache. Caching the stale record puts the departed page's state under
      // the id the arrived page owns, and the next global-state change renders the arrived page's component against
      // that record: the arrived page shows the departed page's values. The second test in
      // tests/client-navigation-during-global-state-refresh.test.ts drives exactly that - bump the key, navigate while
      // the resumed scope's script is in flight, release, change the key again - and shows B with this check and A
      // without it.
      if (globalThis.__RESUX__ !== payload) {
        continue;
      }
      scopeCache.set(scopeId, record);
      affectedScopes.push([scopeId, record]);
    } catch (error) {
      console.error("[resux:global-state] Failed to resume scope " + scopeId + ".", error);
    }
  }

  beginManagedTeleportPatchBatch();
  try {
    await Promise.allSettled(affectedScopes.map(async ([scopeId, scopeRecord]) => {
    const serializedScope = payload.scopes[scopeId];
    if (!serializedScope) {
      return;
    }

    try {
      const component = await importComponent(serializedScope.moduleId, payload.modules, devImportRevision).catch(() => null);
      if (!component || globalThis.__RESUX__ !== payload || scopeCache.get(scopeId) !== scopeRecord) {
        return;
      }

      const patches = component.render(scopeRecord);
      const serialized = component.serialize(scopeRecord);
      serializedScope.props = serialized.props;
      serializedScope.state = serialized.state;
      serializedScope.asyncData = serialized.asyncData;
      applyPatches(scopeId, patches, { flushDeferredTeleports: false });
    } catch (error) {
      console.error("[resux:global-state] Failed to refresh scope " + scopeId + ".", error);
    }
  }));
  } finally {
    endManagedTeleportPatchBatch();
  }
}

function normalizeComponentRegistryKey(key, apiName) {
  const normalizedKey = String(key || "").trim();
  if (!normalizedKey) {
    throw new Error(apiName + "(key) requires a non-empty key.");
  }
  return normalizedKey;
}

function hasOwnRegistryKey(registry, key) {
  return Object.prototype.hasOwnProperty.call(registry, key);
}

function setRegistryValue(registry, key, value) {
  Object.defineProperty(registry, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}

function isPlainJsonBody(body) {
  if (body === null || typeof body !== "object") return false;
  if (Array.isArray(body)) return true;
  const proto = Object.getPrototypeOf(body);
  return proto === Object.prototype || proto === null;
}

function withFetchQuery(url, query) {
  if (!query) return url;
  const entries = Object.entries(query).filter(([, value]) => value != null);
  if (!entries.length) return url;
  const hashAt = url.indexOf("#");
  const base = hashAt < 0 ? url : url.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : url.slice(hashAt);
  const queryAt = base.indexOf("?");
  const pathname = queryAt < 0 ? base : base.slice(0, queryAt);
  const params = new URLSearchParams(queryAt < 0 ? "" : base.slice(queryAt + 1));
  for (const [key, value] of entries) {
    params.delete(key);
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item != null) params.append(key, String(item));
    }
  }
  const search = params.toString();
  return pathname + (search ? "?" + search : "") + hash;
}

function prepareFetchInit(init) {
  if (!init) return undefined;
  if ("query" in init) {
    const { query: _query, ...requestInit } = init;
    init = requestInit;
  }
  if (!isPlainJsonBody(init.body)) return init;
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return Object.assign({}, init, { headers, body: JSON.stringify(init.body) });
}

async function createFetchError(url, response) {
  const error = new Error("Fetch failed for " + url + ": " + response.status);
  error.status = response.status;
  error.statusMessage = response.statusText;
  let data;
  try {
    const text = await response.text();
    try { data = JSON.parse(text); } catch { data = text === "" ? undefined : text; }
  } catch {
    data = undefined;
  }
  error.data = data;
  return error;
}

function createFetchAsyncDataKey(url, init) {
  return "fetch:" + hashFetchIdentity(serializeFetchRequestIdentity(url, init));
}

function serializeFetchRequestIdentity(url, init) {
  const headers = [];
  if (typeof Headers !== "undefined") {
    try {
      new Headers(init?.headers).forEach((value, key) => headers.push([key, value]));
      headers.sort(([left], [right]) => left.localeCompare(right));
    } catch {
    }
  }
  return JSON.stringify({
    url,
    method: String(init?.method ?? "GET").toUpperCase(),
    headers,
    body: serializeFetchRequestBody(init?.body),
    cache: init?.cache ?? "",
    credentials: init?.credentials ?? "",
    integrity: init?.integrity ?? "",
    keepalive: init?.keepalive ?? false,
    mode: init?.mode ?? "",
    redirect: init?.redirect ?? "",
    referrer: init?.referrer ?? "",
    referrerPolicy: init?.referrerPolicy ?? "",
    duplex: init?.duplex ?? "",
    priority: init?.priority ?? ""
  });
}

function serializeFetchRequestBody(body) {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") return ["string", body];
  if (isPlainJsonBody(body)) return ["json", JSON.stringify(body)];
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    return ["url-search-params", body.toString()];
  }
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    return ["form-data", ...Array.from(body.entries()).map(([key, value]) => [
      key,
      typeof value === "string"
        ? ["string", value]
        : ["file", value.name, value.size, value.type, value.lastModified]
    ])];
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    return ["blob", body.name ?? "", body.size, body.type, body.lastModified ?? 0];
  }
  if (body instanceof ArrayBuffer) {
    const bytes = new Uint8Array(body);
    return ["array-buffer", bytes.byteLength, hashFetchBytes(bytes)];
  }
  if (ArrayBuffer.isView(body)) {
    const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return ["array-buffer-view", bytes.byteLength, hashFetchBytes(bytes)];
  }
  return ["body", Object.prototype.toString.call(body)];
}

function hashFetchBytes(bytes) {
  let first = 2166136261;
  let second = 2246822519;
  for (const byte of bytes) {
    first = Math.imul(first ^ byte, 16777619);
    second = Math.imul(second ^ byte, 3266489917);
  }
  return (first >>> 0).toString(16).padStart(8, "0")
    + (second >>> 0).toString(16).padStart(8, "0");
}

function hashFetchIdentity(value) {
  let first = 2166136261;
  let second = 2246822519;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second ^ code, 3266489917);
  }
  return (first >>> 0).toString(16).padStart(8, "0")
    + (second >>> 0).toString(16).padStart(8, "0");
}

function bindTemplateRefs(scope, definition, scopeId) {
  if (!scope || typeof scope !== "object") return;
  const refNames = new Set(Array.isArray(definition.templateRefs) ? definition.templateRefs : []);
  const forRefNames = new Set(Array.isArray(definition.templateForRefs) ? definition.templateForRefs : []);
  if (Array.isArray(definition.template)) {
    const collect = (nodes) => {
      for (const n of nodes) {
        if (n && n.type === "element") {
          if (n.ref) refNames.add(n.ref);
          if (Array.isArray(n.attrs)) {
            for (const a of n.attrs) {
              if (a.name === "ref" && a.kind === "static" && a.value) {
                refNames.add(a.value);
              }
            }
          }
          if (Array.isArray(n.children)) collect(n.children);
        }
      }
    };
    collect(definition.template);
  }
  const scopeRefPrefix = String(scopeId || "") + ":";
  if (scopeRefPrefix !== ":" && typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
    const escapedPrefix = scopeRefPrefix.replace(/["\\]/g, "\\$&");
    for (const el of document.querySelectorAll('[data-rx-ref^="' + escapedPrefix + '"]')) {
      const attrVal = el.getAttribute("data-rx-ref");
      if (attrVal && attrVal.startsWith(scopeRefPrefix)) {
        const dynamicName = attrVal.slice(scopeRefPrefix.length).trim();
        if (dynamicName) {
          refNames.add(dynamicName);
        }
      }
    }
  }

  for (const refName of refNames) {
    const target = scope[refName];
    if (!target || !isRef(target)) continue;
    if (target.__rx_bound_template_ref) continue;
    target.__rx_bound_template_ref = true;

    const proto = Object.getPrototypeOf(target);
    const origDesc = Object.getOwnPropertyDescriptor(target, "value")
      || (proto ? Object.getOwnPropertyDescriptor(proto, "value") : undefined);
    const initialValue = target.value;
    let customValue;
    let hasCustomValue = false;
    let warnedMissing = false;

    Object.defineProperty(target, "value", {
      get() {
        if (origDesc && typeof origDesc.get === "function") {
          origDesc.get.call(this);
        }
        if (hasCustomValue) {
          return customValue;
        }
        const escapedAttr = String(scopeId + ":" + refName).replace(/["\\]/g, "\\$&");
        const selector = '[data-rx-ref="' + escapedAttr + '"]';
        let elements = [];
        if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
          elements = Array.from(document.querySelectorAll(selector));
        }
        if (Array.isArray(initialValue) || forRefNames.has(refName)) {
          warnedMissing = false;
          return elements;
        }
        if (elements.length === 1) {
          warnedMissing = false;
          return elements[0];
        }
        if (elements.length > 1) {
          warnedMissing = false;
          return elements;
        }
        if (!warnedMissing && typeof console !== "undefined" && typeof console.warn === "function" && (typeof process === "undefined" || process.env?.NODE_ENV !== "production")) {
          warnedMissing = true;
          const compName = definition?.name ? "<" + definition.name + ">" : "<Component>";
          console.warn(
            '[resux:template-ref] Template ref "' + refName + '" could not be resolved in the DOM for component ' +
            compName + '. Ensure the element is rendered and not removed by v-if.'
          );
        }
        return initialValue ?? null;
      },
      set(v) {
        hasCustomValue = true;
        customValue = v;
        if (origDesc && typeof origDesc.set === "function") {
          origDesc.set.call(this, v);
        }
      },
      configurable: true,
      enumerable: true
    });
    // Effects created during setup read the ref before this binding existed
    // and saw null. Re-run them now that reads resolve against the live DOM.
    if (target.dep) {
      __rxTriggerEffects(target.dep);
    }
  }
}

// Tracks the setup context currently executing so plain module code (shared utilities) can import
// useState/useAsyncData/useFetch/useHead/useSeoMeta from the bare "resuxjs" specifier and reach the
// active scope, mirroring the server runtime. Scope creation is awaited sequentially everywhere in
// this runtime, so a single active reference stays correct across the awaits inside setup.
let __rxActiveSetupContext = null;
async function withActiveSetupContext(setupContext, execute) {
  const previous = __rxActiveSetupContext;
  __rxActiveSetupContext = setupContext;
  try {
    return await execute();
  } finally {
    __rxActiveSetupContext = previous;
  }
}
function requireActiveSetupContext(name) {
  if (!__rxActiveSetupContext) {
    throw new Error(name + "() is only available while executing a Resux component setup.");
  }
  return __rxActiveSetupContext;
}
export function useState(...args) {
  return requireActiveSetupContext("useState").useState(...args);
}
export function useGlobalState(...args) {
  return requireActiveSetupContext("useGlobalState").useGlobalState(...args);
}
export function apiURL(...args) {
  return requireActiveSetupContext("apiURL").apiURL(...args);
}
export function $fetch(...args) {
  return requireActiveSetupContext("$fetch").$fetch(...args);
}
export function useAsyncData(...args) {
  return requireActiveSetupContext("useAsyncData").useAsyncData(...args);
}
export function useFetch(...args) {
  return requireActiveSetupContext("useFetch").useFetch(...args);
}
export function useRequestHeaders(...args) {
  return requireActiveSetupContext("useRequestHeaders").useRequestHeaders(...args);
}
export function useHead(...args) {
  return requireActiveSetupContext("useHead").useHead(...args);
}
export function useSeoMeta(...args) {
  return requireActiveSetupContext("useSeoMeta").useSeoMeta(...args);
}

// The routing, config and error helpers are setup-scope methods here, so a module-level import reaches the
// active scope the same way useState does. A browser module that imported these from the runtime subpath used
// to bundle the server runtime instead.
export function useRoute(...args) {
  return requireActiveSetupContext("useRoute").useRoute(...args);
}
export function useRouter(...args) {
  return requireActiveSetupContext("useRouter").useRouter(...args);
}
export function useRuntimeConfig(...args) {
  return requireActiveSetupContext("useRuntimeConfig").useRuntimeConfig(...args);
}
export function useError(...args) {
  return requireActiveSetupContext("useError").useError(...args);
}
export function useI18n(...args) {
  return requireActiveSetupContext("useI18n").useI18n(...args);
}
export function useLocalePath(...args) {
  return requireActiveSetupContext("useLocalePath").useLocalePath(...args);
}
export function useSwitchLocalePath(...args) {
  return requireActiveSetupContext("useSwitchLocalePath").useSwitchLocalePath(...args);
}

// A component's own template reads its props by name, the way Vue does, and the setup return only carries them
// when the author assigned defineProps. The props the scope record holds are the ones the parent sent, so a
// render reads them through the scope: a child re-render after a click used to resolve them to undefined and
// write empty text.
function renderScopeOf(scopeRecord) {
  const props = scopeRecord && scopeRecord.props;
  const scope = scopeRecord && scopeRecord.scope;
  if (!props || Object.keys(props).length === 0) return scope;
  return Object.assign(Object.create(scope || null), { props });
}

// The refs a setup created itself (ctx.ref, ctx.reactive) are not in stateRefs, so they are collected while the
// script runs and subscribed afterwards. Without this a plain ref written from a timer would still render nothing.
let activeScopeTracker = null;

// Stops a disposed or replaced scope's watchers. A global ref's dep set keeps the old record reachable, so a watcher
// left running would schedule a patch for a dead scope on every write, once more per navigation.
function disposeScopeRecord(record) {
  if (!record || !Array.isArray(record.stateWatchers)) {
    return;
  }
  for (const watcher of record.stateWatchers) {
    watcher.stop();
  }
  record.stateWatchers.length = 0;
  record.disposed = true;
}

export function createClientComponent(definition) {
  return {
    declaredProps: definition.declaredProps,
    inheritAttrs: definition.inheritAttrs,
    async createScope(serializedScope, route) {
      const stateRefs = Object.create(null);
      const globalStateKeys = new Set(Array.isArray(serializedScope.globalStateKeys) ? serializedScope.globalStateKeys : []);
      const asyncDataRefs = Object.create(null);
      const pendingCompletions = [];
      const mountedCallbacks = [];
      const emitQueue = [];
      const props = serializedScope.props ?? {};
      const setupContext = {
        props,
        ref(value) {
          const created = ref(value);
          if (activeScopeTracker) activeScopeTracker.refs.push(created);
          return created;
        },
        reactive(value) {
          const created = reactive(value);
          if (activeScopeTracker) activeScopeTracker.reactives.push(created);
          return created;
        },
        computed,
        watch,
        watchEffect,
        readonly,
        toRef,
        toRefs,
        unref,
        isRef,
        isReactive,
        isReadonly,
        nextTick,
        useState(key, factory) {
          const normalizedKey = normalizeComponentRegistryKey(key, "useState");
          if (!hasOwnRegistryKey(stateRefs, normalizedKey)) {
            const hasValue = serializedScope.state && hasOwnRegistryKey(serializedScope.state, normalizedKey);
            setRegistryValue(
              stateRefs,
              normalizedKey,
              ref(hasValue ? serializedScope.state[normalizedKey] : createClientStateValue(normalizedKey, factory))
            );
          }
          return stateRefs[normalizedKey];
        },
        useGlobalState(key, factory) {
          const normalizedKey = String(key || "").trim();
          if (normalizedKey) {
            globalStateKeys.add(normalizedKey);
          }
          return useClientGlobalState(key, factory);
        },
        useAsyncData(key, handler) {
          const normalizedKey = normalizeComponentRegistryKey(key, "useAsyncData");
          if (!hasOwnRegistryKey(asyncDataRefs, normalizedKey)) {
            const hasSnapshot = serializedScope.asyncData
              && hasOwnRegistryKey(serializedScope.asyncData, normalizedKey);
            const snapshot = hasSnapshot ? serializedScope.asyncData[normalizedKey] : undefined;
            const resource = createAsyncDataResource(
              snapshot?.value,
              snapshot?.pending ?? false,
              snapshot?.error ?? null
            );
            setRegistryValue(asyncDataRefs, normalizedKey, resource);
            if (resource.pending.value && typeof handler === "function") {
              const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
              if (controller) {
                pendingAsyncDataControllers.add(controller);
                resource.abortController = controller;
              }
              const completion = settleAsyncDataResource(resource, handler, normalizedKey, controller ? controller.signal : undefined)
                .finally(() => {
                  if (controller) {
                    pendingAsyncDataControllers.delete(controller);
                  }
                  resource.abortController = null;
                });
              resource.setCompletion(completion);
              pendingCompletions.push(completion);
            }
          }
          return asyncDataRefs[normalizedKey];
        },
        defineProps() {
          return props;
        },
        defineEmits() {
          return (name, ...args) => {
            emitQueue.push({ name, args });
          };
        },
        emit(name, ...args) {
          emitQueue.push({ name, args });
        },
        defineExpose() {},
        defineSlots() {
          return {};
        },
        defineOptions() {},
        defineModel(name) {
          return ref(props[name === undefined ? "modelValue" : name]);
        },
        useRoute() {
          return route;
        },
        useRouter() {
          return createClientRouter();
        },
        useViewTransition() {
          return useViewTransition();
        },
        useHead() {
        },
        useSeoMeta() {
        },
        useRuntimeConfig() {
          return getClientResuxApp(route).$config;
        },
        useResuxApp() {
          return getClientResuxApp(route);
        },
        useResuxImage() {
          return createClientImageBuilder(route, getClientResuxApp(route).$config);
        },
        apiURL(url) {
          return url;
        },
        useFetch(url, init) {
          const key = createFetchAsyncDataKey(withFetchQuery(url, init?.query), init);
          return setupContext.useAsyncData(key, () => setupContext.$fetch(url, init));
        },
        useRequestHeaders() {
          // A client render has no incoming request behind it. The server render is the only place a header exists, so
          // this answers with nothing rather than pretending one arrived.
          return {};
        },
        async $fetch(url, init) {
          const endDataLoading = beginDataLoading();
          try {
            url = withFetchQuery(url, init?.query);
            const response = await fetch(url, prepareFetchInit(init));
            if (!response.ok) {
              throw await createFetchError(url, response);
            }
            return await response.json();
          } finally {
            endDataLoading();
          }
        },
        useError() {
          return useActiveResuxError();
        },
        clearError(redirect) {
          clearError(redirect);
        },
        showError(input) {
          return showError(input);
        },
        createError(input) {
          return createError(input);
        },
        useLazyPackage(name, options = {}) {
          return useLazyPackage(name, options);
        },
        useClientPackage(name, options = {}) {
          return useClientPackage(name, options);
        },
        usePackageReady(name) {
          return usePackageReady(name);
        },
        defineLazyPackage(name, options = {}) {
          return defineLazyPackage(name, options);
        },
        defineClientOnlyPackage(name, options = {}) {
          return defineClientOnlyPackage(name, options);
        },
        definePackageAdapter(definition) {
          return definePackageAdapter(definition);
        },
        defineClientEnhancement(name, setup) {
          return defineClientEnhancement(name, setup);
        },
        useClientEnhancement(name, options = {}) {
          return useClientEnhancement(name, options);
        },
        onMounted(callback) {
          if (typeof callback === "function") {
            mountedCallbacks.push(callback);
          }
        },
        definePageMeta() {
        },
        useI18n() {
          return useClientI18n(route);
        },
        useAeo(input) {
          const aeo = globalThis.__RESUX_USE_AEO__;
          if (typeof aeo === "function") {
            aeo(input || {});
          }
        },
        useLocalePath() {
          return useClientI18n(route).localePath;
        },
        useSwitchLocalePath() {
          return useClientI18n(route).switchLocalePath;
        },
        useDevice() {
          return useDevice();
        },
        $device: useDevice()
      };
      const tracker = { refs: [], reactives: [] };
      const previousTracker = activeScopeTracker;
      activeScopeTracker = tracker;
      let scope;
      try {
        scope = await withActiveSetupContext(setupContext, () => definition.script(setupContext));
      } finally {
        activeScopeTracker = previousTracker;
      }
      serializedScope.globalStateKeys = [...globalStateKeys];
      const record = { scopeId: serializedScope.id, scope, props, stateRefs, globalStateKeys, asyncDataRefs, pendingCompletions, emitQueue, createdRefs: tracker.refs, createdReactives: tracker.reactives, patchQueued: false, runningHandler: false, stateWatchers: [] };
      // A write that lands outside a handler has to reach the DOM on its own: a debounced fetch, a timer, a socket.
      // The watcher reads the ref, so a write patches the scopes that actually render it and nothing else.
      // Subscribe before bindTemplateRefs wraps a template ref in its DOM-reading getter: that getter warns once when
      // the element is missing, and a read from this subscription would swallow the warning the developer needs.
      subscribeScopeStatePatches(record);
      bindTemplateRefs(scope, definition, serializedScope.id);
      await Promise.allSettled(mountedCallbacks.map((callback) => callback()));
      return record;
    },
    async run(scopeRecord, handlerName, event, eventLocals = {}, emitArgs = null) {
      bindTemplateRefs(scopeRecord.scope, definition, scopeRecord.scopeId);
      const handler = scopeRecord.scope[handlerName];
      if (typeof handler !== "function") {
        throw new Error("Missing resumable handler " + handlerName + ".");
      }
      scopeRecord.runningHandler = true;
      try {
        if (Object.keys(eventLocals).length > 0) {
          await handler(event, eventLocals);
        } else if (emitArgs) {
          await handler(...emitArgs);
        } else {
          await handler(event);
        }
      } finally {
        scopeRecord.runningHandler = false;
      }
      return renderClientPatches(definition.template, renderScopeOf(scopeRecord), definition.styleScopeId, scopeRecord.scopeId, definition.id);
    },
    render(scopeRecord) {
      return renderClientPatches(definition.template, renderScopeOf(scopeRecord), definition.styleScopeId, scopeRecord.scopeId, definition.id);
    },
    // Adds the parent's fallthrough listeners (<Child @click="go" />) to this component's root element.
    injectRootAttrs(html, attrs) {
      const roots = definition.template.filter((node) => node.type !== "text" || node.value.trim().length > 0);
      const root = roots.length === 1 ? roots[0] : null;
      if (!root || root.type !== "element") return html;
      const tag = String(root.tag);
      if (tag === "slot" || tag === "component" || tag === "template" || tag.toLowerCase() === "teleport") return html;
      if (tag.charAt(0) !== tag.charAt(0).toLowerCase()) {
        // A root component is still a placeholder here. The attributes go on its pending entry and the component puts
        // them on its own root when it mounts (it ignores them if it cannot take them, like the server). A component
        // root carrying v-for or v-if is dropped, the same as before this change and as limits.md documents: the
        // placeholder machinery is what carries a component root, and the walk below is about element roots.
        if (root.for) {
          // A component root carrying v-for is carried by the placeholder machinery, not by the walk below: each item is
          // a child entry and takes the attributes on its own root when it mounts. The block still carries the marker,
          // so a re-render puts them back on the items rather than on the placeholders.
          const blockEnd = html.indexOf("<span data-rx-block") === 0 ? html.indexOf(">") : -1;
          if (blockEnd >= 0) return '<span data-rx-fall="' + escapeAttribute(JSON.stringify(attrs)) + '"' + html.slice(5);
          if (html.indexOf("<!--rx-block:") === 0) {
            return '<!--rx-fall:' + encodeURIComponent(JSON.stringify(attrs)).replace(/-/g, "%2D") + '-->' + html;
          }
          return html;
        }
        const child = root.if ? null : /^\s*<span data-rx-child="([^"]+)"/.exec(html);
        const pending = child ? pendingClientChildren.get(child[1]) : undefined;
        if (pending) pending.rootAttrs = pending.rootAttrs.concat(attrs);
        return html;
      }
      // A v-for root renders one element per item and every one of them takes the parent's attributes; a v-if root sits
      // inside a wrapper that is thrown away on every re-render. Both ride on the block: the wrapper carries the
      // attributes as data-rx-fall, or as an rx-fall comment ahead of a comment-range block, and each root inside takes
      // them too, so the first paint needs no second pass.
      if (root.for || root.if) {
        const blockEnd = html.indexOf("<span data-rx-block") === 0 ? html.indexOf(">") : -1;
        if (blockEnd >= 0) {
          const closeAt = html.lastIndexOf("</span>");
          if (closeAt <= blockEnd) return html;
          return '<span data-rx-fall="' + escapeAttribute(JSON.stringify(attrs)) + '"' + html.slice(5, blockEnd + 1)
            + injectAttrsIntoEachRoot(html.slice(blockEnd + 1, closeAt), attrs) + html.slice(closeAt);
        }
        // A block whose roots cannot sit in a span - a table row, a cell, a section - is a comment range instead.
        if (html.indexOf("<!--rx-block:") === 0) {
          const startEnd = html.indexOf("-->") + 3;
          const endAt = html.lastIndexOf("<!--/rx-block");
          // An empty range - a v-if root that is false - still carries the marker: it is what the browser reads back
          // when the block shows the root again, and a marker written only for a block with content is lost for good.
          if (endAt < startEnd) return html;
          return '<!--rx-fall:' + encodeURIComponent(JSON.stringify(attrs)).replace(/-/g, "%2D") + '-->'
            + html.slice(0, startEnd) + injectAttrsIntoEachRoot(html.slice(startEnd, endAt), attrs) + html.slice(endAt);
        }
        return html;
      }
      return injectAttrsIntoHtml(html, attrs);
    },
    // Renders one slot of a component tag written in this component's template (found by its slots id) with the
    // live scope and the locals captured in the payload, so a resumed child shows the parent's current content.
    renderSlotHtml(scopeRecord, slotsId, name, props, locals) {
      const owner = findSlotsOwner(definition.template, slotsId);
      if (!owner || !owner.slots || !Object.prototype.hasOwnProperty.call(owner.slots, name)) return undefined;
      const slot = owner.slots[name];
      const slotLocals = bindClientSlotLocals(slot.param, props, locals || {});
      return slot.children
        .map((child) => renderNode(child, renderScopeOf(scopeRecord), slotLocals, definition.styleScopeId, scopeRecord.scopeId, definition.id))
        .join("");
    },
    renderHtml(scopeRecord) {
      return definition.template
        .map((node) => renderNode(node, renderScopeOf(scopeRecord), {}, definition.styleScopeId, scopeRecord.scopeId, definition.id))
        .join("");
    },
    serialize(scopeRecord) {
      return {
        props: serializeProps(scopeRecord.props ?? {}),
        state: serializeRefs(scopeRecord.stateRefs),
        asyncData: serializeAsyncData(scopeRecord.asyncDataRefs)
      };
    }
  };

    // Reads every ref the scope can render, so a later write schedules a patch of this scope. The subscription is
    // one effect per ref, which costs the client nothing on the wire and nothing at all until a ref changes.
    function subscribeScopeStatePatches(record) {
      const candidates = Object.values(record.stateRefs || {});
      for (const key of record.globalStateKeys || []) {
        const globalRef = globalStateRefs.get(key);
        if (globalRef) candidates.push(globalRef);
      }
      for (const created of record.createdRefs || []) {
        candidates.push(created);
      }
      for (const created of record.createdReactives || []) {
        if (!created || typeof created !== "object") continue;
        const watcher = new __rxReactiveEffect(
          () => { for (const key of Object.keys(created)) { created[key]; } },
          () => scheduleScopePatch(record),
        );
        watcher.run();
        record.stateWatchers.push(watcher);
      }
      for (const candidate of candidates) {
        if (!isRef(candidate)) continue;
        const watcher = new __rxReactiveEffect(
          () => { candidate.value; },
          () => scheduleScopePatch(record),
        );
        watcher.run();
        record.stateWatchers.push(watcher);
      }
    }
    // One patch per task: several writes in the same tick (a fetch that fills three refs) patch once. A task, not a
    // microtask, because the patch has to land after the event dispatch that may be resuming this scope and running
    // its handler: a patch queued during the resume would read the state from before the handler and write a stale
    // value over what the user just typed. A write made while a handler runs is skipped, because the handler's own
    // render pass already carries it.
    function scheduleScopePatch(record) {
      if (record.runningHandler || record.patchQueued) return;
      record.patchQueued = true;
      setTimeout(() => {
        record.patchQueued = false;
        // The scope may have been disposed between the write and this task, and a page torn down by a test or a
        // document swap has no DOM left to patch.
        if (record.disposed || record.runningHandler || typeof document === "undefined") return;
        applyPatches(record.scopeId, renderClientPatches(definition.template, renderScopeOf(record), definition.styleScopeId, record.scopeId, definition.id));
      }, 0);
    }
}

function findSlotsOwner(nodes, slotsId) {
  for (const node of nodes || []) {
    if (!node || node.type !== "element") continue;
    if (node.slotsId === slotsId) return node;
    const inChildren = findSlotsOwner(node.children, slotsId);
    if (inChildren) return inChildren;
    if (node.slots) {
      for (const name of Object.keys(node.slots)) {
        const nested = findSlotsOwner(node.slots[name].children, slotsId);
        if (nested) return nested;
      }
    }
  }
  return null;
}

function bindClientSlotLocals(param, slotProps, locals) {
  if (!param) return locals;
  const next = Object.assign({}, locals);
  if (param.kind === "ident") {
    next[param.name] = slotProps;
    return next;
  }
  for (const pair of param.pairs) next[pair.local] = slotProps[pair.key];
  return next;
}

function normalizeClientPropName(name) {
  return String(name).replace(/-([a-zA-Z0-9])/g, (_, char) => char.toUpperCase());
}

// A server-rendered child that has slots in its payload asks its parent to render them. The provider is
// synchronous and reads the parent's current record, so call this (it imports the parent) before a child re-renders.
async function prepareSlotProviders(scopeId) {
  if (clientSlotProviders.has(scopeId)) return;
  const payload = globalThis.__RESUX__;
  const bindings = payload && payload.scopes && payload.scopes[scopeId] ? payload.scopes[scopeId].slots : null;
  if (!bindings) return;
  const names = Object.keys(bindings);
  const parts = String(bindings[names[0]].ref).split(":");
  const parentScopeId = parts[0];
  const parentModuleId = parts[1];
  if (!parentScopeId || !parentModuleId || !payload.scopes[parentScopeId]) return;
  const parentComponent = await importComponent(parentModuleId, payload.modules, devImportRevision);
  if (!scopeCache.get(parentScopeId)) {
    // The parent is server-rendered and has not resumed: this is where its setup first runs, so a global-state write
    // from its mount is the same re-entry as a page's own, and the parent needs the same mark.
    beginScopeMount(parentScopeId);
    let parentRecord;
    try {
      parentRecord = await parentComponent.createScope(payload.scopes[parentScopeId], payload.route);
    } finally {
      endScopeMount(parentScopeId);
    }
    scopeCache.set(parentScopeId, parentRecord);
  }
  clientSlotProviders.set(scopeId, (name, props) => {
    if (!Object.prototype.hasOwnProperty.call(bindings, name)) return undefined;
    const binding = bindings[name];
    const slotsId = String(binding.ref).split(":")[2];
    return parentComponent.renderSlotHtml(scopeCache.get(parentScopeId), slotsId, name, props, binding.locals);
  });
}

function shouldCaptureDelegatedEvent(eventName) {
  return (
    eventName === "focus"
    || eventName === "blur"
    || eventName === "mouseenter"
    || eventName === "mouseleave"
    || eventName === "pointerenter"
    || eventName === "pointerleave"
    || eventName === "load"
    || eventName === "error"
    || eventName === "loadstart"
    || eventName === "loadedmetadata"
    || eventName === "loadeddata"
    || eventName === "canplay"
    || eventName === "lazy-load-start"
    || eventName === "lazy-load-complete"
    || eventName === "invalid"
  );
}

function registerDelegatedEvent(eventName, useCapture = false) {
  if (!eventName || eventName === "click") {
    return;
  }
  const key = eventName + ":" + (useCapture ? "1" : "0");
  if (registeredDelegatedEvents.has(key)) {
    return;
  }
  registeredDelegatedEvents.add(key);
  document.addEventListener(eventName, (event) => {
    void handleDelegatedEvent(eventName, event);
  }, useCapture);
}

function registerDelegatedEventsFromDom(root = document) {
  const eventNames = new Set();
  const collect = (element) => {
    if (!element || !element.attributes) {
      return;
    }
    for (const attribute of Array.from(element.attributes)) {
      if (!attribute || typeof attribute.name !== "string" || !attribute.name.startsWith("data-rx-on-")) {
        continue;
      }
      const eventName = attribute.name.slice("data-rx-on-".length).trim();
      if (eventName) {
        eventNames.add(eventName);
      }
    }
  };
  if (root && root.nodeType === 1) {
    collect(root);
  }
  const iterableRoot = root && root.querySelectorAll ? root : document;
  if (iterableRoot && iterableRoot.querySelectorAll) {
    iterableRoot.querySelectorAll("*").forEach((element) => collect(element));
  }
  eventNames.forEach((eventName) => {
    registerDelegatedEvent(eventName, shouldCaptureDelegatedEvent(eventName));
  });
}
`;

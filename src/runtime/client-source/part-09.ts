// Client runtime source, part 9 of 9. Concatenated by getClientRuntimeSource() in ../index.ts.
export const clientRuntimePart09 = String.raw`
function normalizeClientImageModifiers(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const modifiers = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === false) {
      if (key === "format" || key === "quality") {
        modifiers[key] = false;
      }
      continue;
    }
    if (entry === undefined || entry === null) {
      continue;
    }
    if (key === "cache") {
      continue;
    }
    if (key === "width" || key === "height" || key === "quality") {
      const numeric = Number(entry);
      if (Number.isFinite(numeric) && numeric > 0) {
        modifiers[key] = Math.round(numeric);
      }
      continue;
    }
    modifiers[key] = entry;
  }
  return modifiers;
}

function buildClientImageSrcset(builder, input) {
  const widthCandidates = resolveClientImageWidthCandidates(input);
  if (widthCandidates.length) {
    return widthCandidates
      .map((width) => builder(input.src, {
        provider: input.provider,
        cache: input.cache,
        width,
        height: resolveClientImageCandidateHeight(input, width),
        quality: input.quality,
        fit: input.fit,
        format: input.format,
        modifiers: input.modifiers
      }) + " " + width + "w")
      .join(", ");
  }
  if (!input.width || !input.densities.length) {
    return undefined;
  }
  return [...new Set(input.densities)]
    .sort((left, right) => left - right)
    .map((density) => {
      const width = Math.max(1, Math.round(input.width * density));
      const height = input.height ? Math.max(1, Math.round(input.height * density)) : undefined;
      return builder(input.src, {
        provider: input.provider,
        cache: input.cache,
        width,
        height,
        quality: input.quality,
        fit: input.fit,
        format: input.format,
        modifiers: input.modifiers
      }) + " " + density + "x";
    })
    .join(", ");
}

function resolveClientImageWidthCandidates(input) {
  const explicitWidths = input.widths.length
    ? normalizeClientImageWidthCandidates(input.widths, input.width)
    : [];
  if (explicitWidths.length) {
    return explicitWidths;
  }
  if (!input.sizes) {
    return [];
  }
  return resolveClientImageWidthsFromSizes(input.sizes, input.densities, input.width);
}

const CLIENT_SIZE_DIGIT = /[0-9]/;
const CLIENT_SIZE_WHITESPACE = /\s/;
const CLIENT_SIZE_WORD_CHARACTER = /[A-Za-z0-9_]/;

// The last <number>px or <number>vw in one sizes descriptor, found by scanning instead of by regex. The pattern this
// replaced, /([0-9]*\.?[0-9]+)\s*(px|vw)\b/g, backtracks quadratically on a digit run with no unit after it, and a sizes
// value can come from page data: 536 ms at 500 digits, 5.3 s at 2000, 41 s at 4000. This is the same scan as the
// server's lastResuxSizeDescriptor in src/runtime/index.ts, and the sizes-parser test compares both copies against one
// frozen table, so a change to one that the other does not share fails the suite.
function lastClientSizeDescriptor(descriptor) {
  let found;
  for (let index = 0; index < descriptor.length; index += 1) {
    const unit = descriptor.startsWith("px", index)
      ? "px"
      : descriptor.startsWith("vw", index)
        ? "vw"
        : undefined;
    if (!unit) {
      continue;
    }
    const after = descriptor[index + 2];
    if (after !== undefined && CLIENT_SIZE_WORD_CHARACTER.test(after)) {
      continue;
    }
    const number = readClientSizeNumberBefore(descriptor, index);
    if (number) {
      found = { number, unit };
    }
  }
  return found;
}

function readClientSizeNumberBefore(descriptor, unitIndex) {
  let index = unitIndex;
  while (index > 0 && CLIENT_SIZE_WHITESPACE.test(descriptor[index - 1])) {
    index -= 1;
  }
  const digitsEnd = index;
  while (index > 0 && CLIENT_SIZE_DIGIT.test(descriptor[index - 1])) {
    index -= 1;
  }
  if (index === digitsEnd) {
    return undefined;
  }
  if (descriptor[index - 1] === ".") {
    index -= 1;
    while (index > 0 && CLIENT_SIZE_DIGIT.test(descriptor[index - 1])) {
      index -= 1;
    }
  }
  return descriptor.slice(index, digitsEnd);
}

function resolveClientImageWidthsFromSizes(sizes, densities, maxWidth) {
  const descriptors = String(sizes)
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const baseWidths = [];
  for (const descriptor of descriptors) {
    const size = lastClientSizeDescriptor(descriptor);
    if (!size) {
      continue;
    }
    const value = Number(size.number);
    if (!Number.isFinite(value) || value <= 0) {
      continue;
    }
    if (size.unit === "px") {
      baseWidths.push(Math.round(value));
      continue;
    }
    for (const viewportWidth of RESUX_CLIENT_RESPONSIVE_VIEWPORT_WIDTHS) {
      baseWidths.push(Math.round((viewportWidth * value) / 100));
    }
  }

  const safeDensities = densities.length
    ? [...new Set(densities)]
      .filter((entry) => Number.isFinite(entry) && entry > 0)
      .sort((left, right) => left - right)
    : [1];
  const expandedWidths = baseWidths.flatMap((width) =>
    safeDensities.map((density) => Math.round(width * density))
  );

  if (!expandedWidths.length && Number.isFinite(maxWidth) && maxWidth > 0) {
    return [Math.max(1, Math.round(maxWidth))];
  }
  return normalizeClientImageWidthCandidates(expandedWidths, maxWidth);
}

function normalizeClientImageWidthCandidates(candidates, maxWidth) {
  const resolvedMaxWidth = Number.isFinite(maxWidth) && maxWidth > 0
    ? Math.round(maxWidth)
    : Number.POSITIVE_INFINITY;
  const normalized = [...new Set(candidates
    .map((entry) => Number(entry))
    .filter((entry) => Number.isFinite(entry) && entry > 0)
    .map((entry) => Math.min(8192, Math.max(1, Math.round(entry)), resolvedMaxWidth)))]
    .sort((left, right) => left - right);
  const compacted = [];
  for (const width of normalized) {
    const previous = compacted[compacted.length - 1];
    const shouldKeep = previous === undefined
      || width - previous >= 24
      || (Number.isFinite(resolvedMaxWidth) && width === resolvedMaxWidth);
    if (shouldKeep) {
      compacted.push(width);
    }
  }
  return compacted;
}

function resolveClientImageCandidateHeight(input, width) {
  if (!input.height) {
    return undefined;
  }
  if (!input.width) {
    return input.height;
  }
  const scaledHeight = Math.round((input.height / input.width) * width);
  return Math.max(1, scaledHeight);
}

function renderClientResuxImgTag(input, src, srcset, styleScopeId) {
  const attrs = [];
  const isDeferredLazy = input.deferLazy && String(input.loading || "").toLowerCase() === "lazy";
  const nativeLazy = !isDeferredLazy && !input.needsRuntime && String(input.loading || "").toLowerCase() === "lazy";
  const placeholderSrc = input.placeholderSrc;
  const placeholderClass = input.placeholderClass;
  const placeholderStyle = input.placeholderStyle;
  const aspectRatioStyle = resolveClientAspectRatioStyle(input.width, input.height, input.attrs.style, placeholderStyle);
  const placeholderBackground = placeholderSrc
    ? "background-image: url('" + placeholderSrc + "'); background-size: cover; background-position: center; background-repeat: no-repeat"
    : undefined;
  const mergedClass = mergeClientClassNames(input.attrs.class, placeholderClass);
  const mergedStyle = mergeClientInlineStyles(
    input.attrs.style,
    aspectRatioStyle,
    placeholderBackground,
    placeholderStyle
  );
  const initialSrc = isDeferredLazy
    ? RESUX_LAZY_PLACEHOLDER_SRC
    : src;
  const mergedAttrs = {
    ...input.attrs,
    ...(mergedClass ? { class: mergedClass } : {}),
    ...(mergedStyle ? { style: mergedStyle } : {}),
    src: initialSrc,
    alt: input.alt,
    loading: input.loading,
    decoding: input.decoding,
    "data-resux-media": "img",
    ...(nativeLazy ? {} : { "data-resux-img": isDeferredLazy ? "idle" : "loading" }),
    ...(!isDeferredLazy && !nativeLazy ? { "data-resux-loading": "true" } : {}),
    ...(isDeferredLazy ? { "data-rx-lazy-image": "true" } : {}),
    ...(isDeferredLazy ? { "data-resux-lazy": "true" } : {}),
    ...(isDeferredLazy ? { "data-rx-lazy-src": src, "data-src": src } : {}),
    ...(isDeferredLazy ? { "data-rx-lazy-root-margin": input.lazyRootMargin } : {}),
    ...(isDeferredLazy ? { "data-rx-lazy-threshold": String(input.lazyThreshold) } : {}),
    ...(isDeferredLazy && srcset ? { "data-rx-lazy-srcset": srcset, "data-srcset": srcset } : {}),
    ...(isDeferredLazy && input.sizes ? { "data-rx-lazy-sizes": input.sizes } : {}),
    ...(placeholderSrc ? { "data-rx-placeholder-src": placeholderSrc, "data-placeholder": placeholderSrc } : {}),
    ...(placeholderClass ? { "data-rx-placeholder-class": placeholderClass } : {}),
    ...(placeholderStyle ? { "data-rx-placeholder-style": placeholderStyle } : {}),
    ...(placeholderSrc ? { "data-rx-placeholder-active": "true", "data-resux-placeholder-active": "true" } : {}),
    ...(input.fallbackSrc ? { "data-rx-fallback-src": input.fallbackSrc } : {}),
    ...(input.fetchPriority ? { fetchpriority: input.fetchPriority } : {}),
    ...(input.width ? { width: String(input.width) } : {}),
    ...(input.height ? { height: String(input.height) } : {}),
    ...(!isDeferredLazy && srcset ? { srcset } : {}),
    ...(!isDeferredLazy && input.sizes ? { sizes: input.sizes } : {})
  };
  for (const [name, value] of Object.entries(mergedAttrs)) {
    if (value === undefined || value === null) {
      continue;
    }
    attrs.push(name + '="' + escapeAttribute(String(value)) + '"');
  }
  if (styleScopeId) {
    attrs.push(styleScopeId + '=""');
  }
  const attrText = attrs.length ? " " + attrs.join(" ") : "";
  return "<img" + attrText + ">";
}

function parseClientImageFormats(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry).trim().toLowerCase()).filter(Boolean);
  }
  if (typeof value !== "string") {
    return [];
  }
  return value.split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean);
}

function parseClientImageNumberList(value) {
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : null;
  if (!values) {
    return undefined;
  }
  const numbers = values
    .map((entry) => Number(entry))
    .filter((entry) => Number.isFinite(entry) && entry > 0)
    .map((entry) => Math.round(entry));
  return numbers.length ? numbers : undefined;
}

function readClientStringProp(value) {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
}

function readClientNumberProp(value) {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string"
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }
  return Math.round(parsed);
}

function readClientBooleanProp(value, fallback) {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "") {
      return true;
    }
    if (normalized === "true" || normalized === "1" || normalized === "yes") {
      return true;
    }
    if (normalized === "false" || normalized === "0" || normalized === "no") {
      return false;
    }
  }
  return fallback;
}

function resolveClientPlaceholderSource(value) {
  if (value === undefined || value === null || value === false) {
    return undefined;
  }
  if (value === true) {
    return RESUX_DEFAULT_PLACEHOLDER_SRC;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const normalized = trimmed.toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
    return RESUX_DEFAULT_PLACEHOLDER_SRC;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") {
    return undefined;
  }
  if (normalized === "empty") {
    return undefined;
  }
  const modeSource = createClientModePlaceholderDataUri(normalized);
  if (modeSource) {
    return modeSource;
  }
  if (looksLikeClientMediaSource(trimmed)) {
    return trimmed;
  }
  return createClientTextPlaceholderDataUri(trimmed);
}

function createClientModePlaceholderDataUri(mode) {
  if (mode === "blur") {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" role="img" aria-label="Blur placeholder">'
      + '<defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="50%" stop-color="#1e293b"/><stop offset="100%" stop-color="#0b1220"/></linearGradient></defs>'
      + '<rect width="800" height="450" fill="url(#g)"/>'
      + '<rect x="32" y="32" width="736" height="386" rx="28" fill="rgba(255,255,255,0.06)"/>'
      + '</svg>';
    return "data:image/svg+xml," + encodeURIComponent(svg);
  }
  if (mode === "skeleton") {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" role="img" aria-label="Skeleton placeholder">'
      + '<rect width="800" height="450" fill="#0f172a"/>'
      + '<rect x="32" y="32" width="736" height="386" rx="28" fill="#1e293b"/>'
      + '<rect x="72" y="290" width="420" height="24" rx="12" fill="#334155"/>'
      + '<rect x="72" y="330" width="300" height="20" rx="10" fill="#475569"/>'
      + '</svg>';
    return "data:image/svg+xml," + encodeURIComponent(svg);
  }
  if (mode === "spinner") {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" role="img" aria-label="Spinner placeholder">'
      + '<rect width="800" height="450" fill="#0f172a"/>'
      + '<circle cx="400" cy="225" r="62" fill="none" stroke="#334155" stroke-width="14"/>'
      + '<path d="M400 163a62 62 0 0 1 54 31" fill="none" stroke="#38bdf8" stroke-width="14" stroke-linecap="round"/>'
      + '</svg>';
    return "data:image/svg+xml," + encodeURIComponent(svg);
  }
  return undefined;
}

function looksLikeClientMediaSource(value) {
  return value.startsWith("/")
    || value.startsWith("./")
    || value.startsWith("../")
    || value.startsWith("http://")
    || value.startsWith("https://")
    || value.startsWith("data:image/")
    || value.startsWith("blob:");
}

function createClientTextPlaceholderDataUri(value) {
  const safeLabel = escapeClientSvgText(value);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" role="img" aria-label="' + safeLabel + '">'
    + '<rect width="640" height="360" fill="#0f172a"/>'
    + '<rect x="24" y="24" width="592" height="312" rx="20" fill="#111827" stroke="#334155" stroke-width="2"/>'
    + '<text x="320" y="192" fill="#cbd5e1" font-size="30" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif">' + safeLabel + '</text>'
    + '</svg>';
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

function escapeClientSvgText(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function mergeClientClassNames() {
  const values = Array.from(arguments);
  const tokens = values
    .flatMap((value) => String(value || "").split(/\s+/))
    .map((token) => token.trim())
    .filter(Boolean);
  return tokens.length ? [...new Set(tokens)].join(" ") : undefined;
}

function mergeClientInlineStyles() {
  const values = Array.from(arguments);
  const parts = values
    .flatMap((value) => String(value || "").split(";"))
    .map((entry) => entry.trim())
    .filter(Boolean);
  return parts.length ? parts.join("; ") : undefined;
}

function hasClientInlineStyleProperty(styleValue, propertyName) {
  if (typeof styleValue !== "string") {
    return false;
  }
  const normalized = String(propertyName).replace(/[.*+?^{}$()|[\]\\]/g, "\\$&");
  const pattern = new RegExp("(^|;)\\s*" + normalized + "\\s*:", "i");
  return pattern.test(styleValue);
}

function resolveClientAspectRatioStyle(width, height) {
  const styleValues = Array.from(arguments).slice(2);
  if (!width || !height) {
    return undefined;
  }
  if (styleValues.some((entry) => hasClientInlineStyleProperty(entry, "aspect-ratio"))) {
    return undefined;
  }
  return "aspect-ratio: " + width + " / " + height;
}

function inferClientImageMimeTypeFromSource(src) {
  const clean = String(src || "").split(/[?#]/)[0].toLowerCase();
  if (!clean) {
    return undefined;
  }
  const dotIndex = clean.lastIndexOf(".");
  if (dotIndex < 0) {
    return undefined;
  }
  const extension = clean.slice(dotIndex + 1);
  if (!extension) {
    return undefined;
  }
  return clientImageMimeType(extension);
}

function resolveClientPictureSourceInputs(value, fallbackInput) {
  if (!Array.isArray(value)) {
    return [];
  }
  const resolved = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const record = entry;
    const src = readClientStringProp(record.src) || fallbackInput.src;
    if (!src) {
      continue;
    }
    const hasQuality = Object.prototype.hasOwnProperty.call(record, "quality");
    const hasFormat = Object.prototype.hasOwnProperty.call(record, "format");
    const explicitFormat = readClientStringProp(record.format);
    const explicitQuality = readClientNumberProp(record.quality);
    const widths = parseClientImageNumberList(record.widths) || fallbackInput.widths;
    const baseModifiers = normalizeClientImageModifiers(record.modifiers);
    const modifiers = normalizeClientImageModifiers({
      ...fallbackInput.modifiers,
      ...baseModifiers,
      ...(hasFormat && !explicitFormat ? { format: false } : {}),
      ...(hasQuality && !explicitQuality ? { quality: false } : {}),
      ...(readClientStringProp(record.fit) ? { fit: readClientStringProp(record.fit) } : {}),
      ...(readClientNumberProp(record.width) ? { width: readClientNumberProp(record.width) } : {}),
      ...(readClientNumberProp(record.height) ? { height: readClientNumberProp(record.height) } : {}),
      ...(explicitQuality ? { quality: explicitQuality } : {}),
      ...(explicitFormat ? { format: explicitFormat } : {})
    });
    resolved.push({
      src,
      srcset: readClientStringProp(record.srcset),
      type: readClientStringProp(record.type),
      media: readClientStringProp(record.media),
      sizes: readClientStringProp(record.sizes) || fallbackInput.sizes,
      width: readClientNumberProp(record.width) || fallbackInput.width,
      height: readClientNumberProp(record.height) || fallbackInput.height,
      widths,
      quality: hasQuality ? explicitQuality : fallbackInput.quality,
      format: hasFormat ? explicitFormat : fallbackInput.format,
      fit: readClientStringProp(record.fit) || fallbackInput.fit,
      modifiers
    });
  }
  return resolved;
}

function resolveClientVideoSources(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const sources = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const src = readClientStringProp(entry.src);
    if (!src) {
      continue;
    }
    const quality = normalizeClientVideoQualityLabel(entry.quality)
      || normalizeClientVideoQualityLabel(entry.label);
    sources.push({
      src,
      type: readClientStringProp(entry.type),
      ...(quality ? { quality } : {})
    });
  }
  return sources;
}

function normalizeClientVideoQualityId(value) {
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

function normalizeClientVideoTransformQuality(value) {
  if (value === null || value === undefined || value === false) {
    return undefined;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      return undefined;
    }
    return Math.max(144, Math.min(4320, Math.round(value)));
  }
  if (typeof value === "string") {
    const raw = value.trim().toLowerCase();
    if (!raw) {
      return undefined;
    }
    const numeric = raw.endsWith("p") ? raw.slice(0, -1) : raw;
    const parsed = Number(numeric);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return undefined;
    }
    return Math.max(144, Math.min(4320, Math.round(parsed)));
  }
  return undefined;
}

function normalizeClientVideoQualityLabel(value) {
  const numeric = normalizeClientVideoTransformQuality(value);
  return numeric ? String(numeric) + "p" : undefined;
}

function resolveClientVideoQualityOptions(value, fallbackSources, fallbackSrc) {
  if (!Array.isArray(value)) {
    return deriveClientVideoQualityOptionsFromSources(fallbackSources);
  }
  const resolved = [];
  const usedIds = new Set();
  let autoIndex = 0;
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const explicitSources = resolveClientVideoSources(entry.sources);
    const directSrc = readClientStringProp(entry.src);
    const directType = readClientStringProp(entry.type);
    const sources = explicitSources.length
      ? explicitSources
      : directSrc
        ? [{ src: directSrc, type: directType }]
        : [];
    if (!sources.length) {
      continue;
    }
    const rawLabel = readClientStringProp(entry.label);
    const rawId = normalizeClientVideoQualityId(entry.id)
      || normalizeClientVideoQualityId(rawLabel)
      || ("q" + String(autoIndex + 1));
    let candidateId = rawId;
    while (usedIds.has(candidateId)) {
      autoIndex += 1;
      candidateId = rawId + "-" + String(autoIndex + 1);
    }
    usedIds.add(candidateId);
    autoIndex += 1;
    const label = rawLabel || candidateId.toUpperCase();
    resolved.push({
      id: candidateId,
      label,
      sources
    });
  }
  if (resolved.length > 0) {
    return resolved;
  }
  const fromSources = deriveClientVideoQualityOptionsFromSources(fallbackSources);
  if (fromSources.length > 0) {
    return fromSources;
  }
  if (fallbackSrc) {
    return [];
  }
  return [];
}

function deriveClientVideoQualityOptionsFromSources(sources) {
  if (!Array.isArray(sources) || sources.length === 0) {
    return [];
  }
  const grouped = new Map();
  for (const source of sources) {
    const qualityLabel = normalizeClientVideoQualityLabel(source.quality);
    if (!qualityLabel) {
      continue;
    }
    const id = normalizeClientVideoQualityId(qualityLabel);
    if (!id) {
      continue;
    }
    let entry = grouped.get(id);
    if (!entry) {
      entry = { id, label: qualityLabel, sources: [] };
      grouped.set(id, entry);
    }
    entry.sources.push({
      src: source.src,
      ...(source.type ? { type: source.type } : {}),
      quality: qualityLabel
    });
  }
  const resolved = Array.from(grouped.values())
    .filter((entry) => Array.isArray(entry.sources) && entry.sources.length > 0)
    .sort((left, right) => {
      const leftHeight = normalizeClientVideoTransformQuality(left.label) ?? Number.POSITIVE_INFINITY;
      const rightHeight = normalizeClientVideoTransformQuality(right.label) ?? Number.POSITIVE_INFINITY;
      return leftHeight - rightHeight;
    });
  return resolved.length > 1 ? resolved : [];
}

function resolveClientVideoDefaultQuality(value, qualities) {
  if (!Array.isArray(qualities) || qualities.length === 0) {
    return undefined;
  }
  const explicit = normalizeClientVideoQualityId(value);
  if (explicit && qualities.some((entry) => entry.id === explicit)) {
    return explicit;
  }
  return qualities[0].id;
}

function serializeClientVideoQualityOptions(options) {
  return JSON.stringify((Array.isArray(options) ? options : []).map((entry) => ({
    id: entry.id,
    label: entry.label,
    sources: (Array.isArray(entry.sources) ? entry.sources : []).map((source) => ({
      src: source.src,
      ...(source.type ? { type: source.type } : {})
    }))
  })));
}

function normalizeClientVideoPlaybackSpeed(value) {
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

function resolveClientVideoPlaybackSpeeds(value) {
  const rawValues = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : null;
  if (!rawValues) {
    return [0.5, 0.75, 1, 1.25, 1.5, 2];
  }
  const normalized = rawValues
    .map((entry) => normalizeClientVideoPlaybackSpeed(entry))
    .filter((entry) => Number.isFinite(entry));
  const uniqueSorted = [...new Set(normalized)].sort((left, right) => left - right);
  return uniqueSorted.length ? uniqueSorted : [0.5, 0.75, 1, 1.25, 1.5, 2];
}

function resolveClientVideoDefaultSpeed(value, speeds) {
  const fallback = speeds.includes(1) ? 1 : (speeds[0] || 1);
  const explicit = normalizeClientVideoPlaybackSpeed(value);
  if (!explicit) {
    return fallback;
  }
  if (speeds.includes(explicit)) {
    return explicit;
  }
  let nearest = speeds[0] || explicit;
  let nearestDelta = Math.abs(nearest - explicit);
  for (const speed of speeds) {
    const delta = Math.abs(speed - explicit);
    if (delta < nearestDelta) {
      nearest = speed;
      nearestDelta = delta;
    }
  }
  return nearest;
}

function serializeClientVideoPlaybackSpeeds(speeds) {
  return speeds.map((entry) => String(entry)).join(",");
}

function formatClientVideoPlaybackRateLabel(value) {
  const normalized = Number.isFinite(value) && value > 0 ? value : 1;
  const rounded = Math.round(normalized * 100) / 100;
  const text = Number.isInteger(rounded) ? String(Math.trunc(rounded)) : String(rounded);
  return text + "x";
}

function clientImageMimeType(format) {
  const normalized = String(format || "").trim().toLowerCase();
  if (!normalized) {
    return "image/*";
  }
  if (normalized === "jpg") {
    return "image/jpeg";
  }
  return normalized.startsWith("image/") ? normalized : "image/" + normalized;
}

function nativeElementTag(node) {
  if (node.tag === "ResuxLink") {
    return "a";
  }
  if (node.tag === "ResuxImg") {
    return "img";
  }
  if (node.tag === "ResuxPicture") {
    return "picture";
  }
  if (node.tag === "ClientEnhance" || node.tag === "ResuxClientEnhance") {
    const asAttr = node.attrs.find(a => a.name === "as");
    return (asAttr && asAttr.kind === "static" ? asAttr.value : "section");
  }
  return node.tag;
}

function nativeAttributeName(node, name) {
  if (node.tag === "ResuxLink" || node.tag === "NuxtLink" || node.tag === "RouterLink") {
    if (name === "to") {
      return "href";
    }
    if (name === "viewTransition" || name === "view-transition") {
      return "data-view-transition";
    }
    if (name === "activeClass" || name === "active-class") {
      return RESUX_ACTIVE_LINK_ATTRIBUTE;
    }
  }
  if (node.tag === "ClientEnhance" || node.tag === "ResuxClientEnhance") {
    // The same map the server reads, injected into this source by assembleClientRuntimeSource. A hand-copied list here
    // meant a seventh attribute server-side would silently not apply in the browser.
    return CLIENT_ENHANCE_ATTR_MAP[name] ?? name;
  }
  // Same rule as the server: key is compiled data, never an attribute. It travels in the block payload instead.
  if (name === "key") {
    return "key";
  }
  return name;
}

const activeCssTransitions = new WeakMap();
const reactiveBlockTransitionRevisions = new WeakMap();

function transitionBoundaryFor(element) {
  return element && element.closest ? element.closest("[data-rx-transition]") : null;
}

function transitionNameFromBoundary(boundary) {
  const candidate = String(boundary?.getAttribute?.("data-rx-transition") || "v").trim();
  return /^[A-Za-z0-9_-]+$/.test(candidate) ? candidate : "v";
}

function transitionReducedMotion() {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function cssTimeTokenMs(value) {
  const normalized = String(value || "").trim();
  if (!normalized) return 0;
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed)) return 0;
  return normalized.endsWith("ms") ? parsed : parsed * 1000;
}

function maxCssMotionTime(durationValue, delayValue) {
  const durations = String(durationValue || "0s").split(",").map(cssTimeTokenMs);
  const delays = String(delayValue || "0s").split(",").map(cssTimeTokenMs);
  const length = Math.max(durations.length, delays.length);
  let max = 0;
  for (let index = 0; index < length; index += 1) {
    const duration = durations[index % durations.length] || 0;
    const delay = delays[index % delays.length] || 0;
    max = Math.max(max, duration + delay);
  }
  return max;
}

function cssAnimationIterationToken(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (!normalized || normalized === "infinite") return 1;
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 1;
}

function maxCssAnimationTime(durationValue, delayValue, iterationValue) {
  const durations = String(durationValue || "0s").split(",").map(cssTimeTokenMs);
  const delays = String(delayValue || "0s").split(",").map(cssTimeTokenMs);
  const iterations = String(iterationValue || "1").split(",").map(cssAnimationIterationToken);
  const length = Math.max(durations.length, delays.length, iterations.length);
  let max = 0;
  for (let index = 0; index < length; index += 1) {
    const duration = durations[index % durations.length] || 0;
    const delay = delays[index % delays.length] || 0;
    const iterationsCount = iterations[index % iterations.length] ?? 1;
    max = Math.max(max, delay + duration * iterationsCount);
  }
  return max;
}

function cssMotionTime(element) {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return 0;
  const style = window.getComputedStyle(element);
  return Math.max(
    maxCssMotionTime(style.transitionDuration, style.transitionDelay),
    maxCssAnimationTime(style.animationDuration, style.animationDelay, style.animationIterationCount)
  );
}

function cancelCssTransition(element) {
  const active = activeCssTransitions.get(element);
  if (active) active.cancel();
}

function runCssTransition(element, name, phase, onDone) {
  cancelCssTransition(element);
  if (!element || !element.classList || transitionReducedMotion()) {
    onDone?.();
    return;
  }

  const fromClass = name + "-" + phase + "-from";
  const activeClass = name + "-" + phase + "-active";
  const toClass = name + "-" + phase + "-to";
  let timer = 0;
  let cancelled = false;

  const cleanup = () => {
    element.classList.remove(fromClass, activeClass, toClass);
  };
  const finish = () => {
    if (cancelled) return;
    cleanup();
    activeCssTransitions.delete(element);
    onDone?.();
  };
  const cancel = () => {
    cancelled = true;
    if (timer) window.clearTimeout(timer);
    cleanup();
    if (activeCssTransitions.get(element)?.cancel === cancel) {
      activeCssTransitions.delete(element);
    }
  };

  activeCssTransitions.set(element, { cancel });
  element.classList.add(fromClass, activeClass);
  element.getBoundingClientRect?.();
  element.classList.remove(fromClass);
  element.classList.add(toClass);
  timer = window.setTimeout(finish, Math.max(16, cssMotionTime(element) + 32));
}

function replaceManagedRuntimeHtml(element, value, preparedTeleportSources = []) {
  const externalTeleportSources = [
    ...preparedTeleportSources,
    ...prepareManagedTeleportsForTargetReplacement(element),
  ];
  cleanupManagedTeleports(element);
  unmountVueIslands(element);
  element.innerHTML = value;
  reconcileDefaultTeleportTarget();
  mountManagedTeleports(element, { deferMissingTarget: true });
  remountPreparedManagedTeleports(externalTeleportSources, { deferMissingTarget: true });
}

function refreshPatchedBlock(element, value) {
  replaceManagedRuntimeHtml(element, value);
  initializeManagedRuntimeContent(document);
}

// The keys of the children a block element currently holds. The server records them in the payload under the block's
// own identity (its data-rx-block attribute), and every block patch replaces that record with the keys it brought, so
// pairing old children with new ones never depends on an attribute in the markup that an innerHTML rewrite can drop.
const blockChildKeyRecords = new WeakMap();

function blockChildKeysFor(element, patch) {
  const payload = globalThis.__RESUX__;
  const blockId = element && element.getAttribute ? element.getAttribute("data-rx-block") : "";
  const seeded = blockId && payload && payload.blocks ? payload.blocks[blockId] : undefined;
  const previous = blockChildKeyRecords.get(element) || (Array.isArray(seeded) ? seeded : null);
  const next = patch && Array.isArray(patch.keys) ? patch.keys : null;
  const record = next || previous;
  if (record) blockChildKeyRecords.set(element, record);
  return { previous, next };
}

function patchTransitionGroup(element, value, boundary, revision, patch) {
  const name = transitionNameFromBoundary(boundary);
  const { previous, next } = blockChildKeysFor(element, patch);
  for (const stale of Array.from(element.children || [])) {
    if (stale.getAttribute?.("data-rx-transition-leaving") !== "true") continue;
    cancelCssTransition(stale);
    unmountVueIslands(stale);
    stale.remove();
  }

  const oldChildren = Array.from(element.children || []);
  oldChildren.forEach(cancelCssTransition);
  const oldKeys = new Map();
  // A record that does not line up with the children in the DOM says nothing about which child is which, so it is
  // treated as no record at all: every arriving child enters and nothing is held back as leaving. Guessing a pairing
  // from position is how one child ends up wearing another's content.
  if (previous && previous.length === oldChildren.length) {
    oldChildren.forEach((child, index) => {
      if (previous[index]) oldKeys.set(previous[index], child);
    });
  }

  const template = document.createElement("template");
  template.innerHTML = value;
  const nextElements = Array.from(template.content.children || []);
  const nextKeys = new Set((next || []).filter(Boolean));
  const removed = [...oldKeys.entries()]
    .filter(([key]) => !nextKeys.has(key))
    .map(([, child]) => child);

  const externalTeleportSources = new Set();
  for (const child of removed) {
    for (const source of prepareManagedTeleportsForTargetReplacement(child)) {
      externalTeleportSources.add(source);
    }
    cleanupManagedTeleports(child);
    child.remove();
  }

  if (reactiveBlockTransitionRevisions.get(element) !== revision) return;
  replaceManagedRuntimeHtml(element, value, [...externalTeleportSources]);
  initializeManagedRuntimeContent(document);

  const nextChildren = Array.from(element.children || []);
  nextChildren.forEach((child, index) => {
    const key = next ? next[index] : "";
    if ((key && !oldKeys.has(key)) || (oldChildren.length === 0 && !key)) {
      runCssTransition(child, name, "enter");
    }
  });

  if (!removed.length) return;

  if (transitionReducedMotion()) {
    for (const child of removed) {
      unmountVueIslands(child);
    }
    return;
  }

  for (const child of removed) {
    child.setAttribute("data-rx-transition-leaving", "true");
    element.appendChild(child);
    runCssTransition(child, name, "leave", () => {
      unmountVueIslands(child);
      child.remove();
    });
  }
}

function patchTransitionBlock(element, patch) {
  const boundary = transitionBoundaryFor(element);
  if (!boundary) return false;
  const value = patch.value;

  const revision = (reactiveBlockTransitionRevisions.get(element) || 0) + 1;
  reactiveBlockTransitionRevisions.set(element, revision);

  if (boundary.getAttribute("data-rx-transition-group") === "true") {
    patchTransitionGroup(element, value, boundary, revision, patch);
    return true;
  }

  const hadContent = Boolean(element.firstElementChild || String(element.textContent || "").trim());
  const hasContent = String(value || "").trim().length > 0;
  const name = transitionNameFromBoundary(boundary);
  const current = element.firstElementChild;
  if (current) cancelCssTransition(current);

  if (hadContent && !hasContent && current) {
    runCssTransition(current, name, "leave", () => {
      if (reactiveBlockTransitionRevisions.get(element) === revision) {
        refreshPatchedBlock(element, value);
      }
    });
    return true;
  }

  refreshPatchedBlock(element, value);
  if (!hadContent && hasContent) {
    const entered = element.firstElementChild;
    if (entered) runCssTransition(entered, name, "enter");
  }
  return true;
}

function patchTransitionVisibility(element, shouldHide) {
  const boundary = transitionBoundaryFor(element);
  if (!boundary || boundary.getAttribute("data-rx-transition-group") === "true") return false;

  const name = transitionNameFromBoundary(boundary);
  cancelCssTransition(element);
  if (shouldHide) {
    if (element.hasAttribute("hidden")) return true;
    runCssTransition(element, name, "leave", () => element.setAttribute("hidden", "true"));
    return true;
  }

  const wasHidden = element.hasAttribute("hidden");
  element.removeAttribute("hidden");
  if (wasHidden) runCssTransition(element, name, "enter");
  return true;
}

function applyPatches(scopeId, patches, options = {}) {
  let needsLazyImageActivation = false;
  let needsActiveLinkSync = false;
  let needsDelegatedEventRegistration = false;
  let needsTeleportFallbackReconciliation = false;
  for (const patch of patches) {
    if (patch.type === "child") {
      void refreshClientChildProps(scopeId, patch);
      continue;
    }
    const elements = document.querySelectorAll(managedTeleportPatchSelector(scopeId, patch));
    if (patch.type === "text") {
      // A textarea's text content only sets its default value once the field has been typed in, so a raw-text host
      // keeps its value in step too.
      elements.forEach((element) => {
        element.textContent = patch.value;
        if (element.tagName === "TEXTAREA") element.value = patch.value;
      });
      continue;
    }
    if (patch.type === "attr") {
      const teleportPatch = String(patch.attr || "").startsWith("data-rx-teleport-");
      if (teleportPatch) {
        const bindingKey = scopeId + ":" + patch.id;
        for (const source of managedTeleportSourcesForBinding(bindingKey)) {
          updateManagedTeleportCommentSource(source, patch.attr, patch.value, bindingKey);
          syncManagedTeleportSource(source, { deferMissingTarget: true });
        }
      }
      elements.forEach((element) => {
        const parentMarker = (patch.attr === "class" ? "data-rx-fc-" : patch.attr === "style" ? "data-rx-fs-" : "") + scopeId + "-" + patch.id;
        if ((patch.attr === "class" || patch.attr === "style") && element.hasAttribute(parentMarker)) {
          patchFallthroughAttribute(element, patch.attr, parentMarker, patch.value);
          return;
        }
        // False is "absent" only for a boolean attribute; for everything else, aria-* included, it is the value "false".
        // The rule lives in one place, isFalseBooleanAttributeValue, so a value the server reads as false ("False",
        // " false ") is read the same way here instead of leaving the attribute on an element the server rendered bare.
        const removeAttribute = patch.value == null || isFalseBooleanAttributeValue(patch.attr, patch.value);
        if (patch.attr === "id") {
          const previousId = element.getAttribute("id");
          const nextId = removeAttribute ? null : String(patch.value);
          if (previousId !== nextId && (previousId === "teleports" || nextId === "teleports")) {
            needsTeleportFallbackReconciliation = true;
          }
        }
        const teleportElementTarget = patch.attr === "data-rx-teleport-to"
          && isManagedTeleportElementTarget(patch.value);
        if (patch.attr === "hidden" && patchTransitionVisibility(element, !removeAttribute)) return;
        if (teleportElementTarget) {
          managedTeleportLiveTargets.set(element, patch.value);
        } else {
          if (patch.attr === "data-rx-teleport-to") managedTeleportLiveTargets.delete(element);
          // A guard, not a path anything takes: no producer emits an attr patch for a key any more, and nothing reads
          // data-key since the transition group takes its keys from the payload. It stays so that a stray key patch
          // writes data-key rather than the invalid key attribute Vue never renders.
          const patchAttrName = patch.attr === "key" ? "data-key" : patch.attr;
          if (removeAttribute) {
            element.removeAttribute(patchAttrName);
            if (patch.attr === "value" && "value" in element) element.value = "";
          } else {
            element.setAttribute(patchAttrName, String(patch.value));
            if (patch.attr === "value" && "value" in element) element.value = patch.value;
          }
          if (patch.attr === "checked" && "checked" in element) element.checked = !removeAttribute;
        }
        if (patch.attr === "class" || patch.attr === "style") restoreFallthroughContribution(element, patch.attr);
        if (patch.attr === "class" && element.hasAttribute(RESUX_ACTIVE_LINK_ATTRIBUTE)) applyActiveLinkState(element, currentActiveLinkPath());
        if (teleportPatch) syncManagedTeleportSource(element, { deferMissingTarget: true });
      });
      continue;
    }
    if (patch.type === "block" && elements.length === 0) {
      for (const range of findBlockRanges(scopeId + ":" + patch.id)) patchBlockRange(range, blockRangeFallthrough(range, patch.value));
      void mountVueIslands(document);
      needsLazyImageActivation = true;
      needsDelegatedEventRegistration = true;
      continue;
    }
    elements.forEach((element) => {
      const held = patch.type === "block" && (clientChildRoots.size > 0 || globalThis.__RESUX__?.componentIds) ? holdClientChildrenOfBlock(element) : null;
      if (patch.type === "block" && element.hasAttribute("data-rx-fall")) {
        try { patch.value = injectAttrsIntoEachRoot(patch.value, JSON.parse(element.getAttribute("data-rx-fall"))); } catch {}
      }
      if (patch.type !== "html" && patchTransitionBlock(element, patch)) return;
      replaceManagedRuntimeHtml(element, patch.value);
      if (typeof patch.value === "string" && patch.value.indexOf(RESUX_ACTIVE_LINK_ATTRIBUTE) !== -1) needsActiveLinkSync = true;
      if (held) restoreClientChildrenOfBlock(element, held);
      void mountVueIslands(document);
      needsLazyImageActivation = true;
      needsDelegatedEventRegistration = true;
    });
  }
  if (needsTeleportFallbackReconciliation) {
    reconcileDefaultTeleportTarget();
  }
  if (
    deferredManagedTeleportSources.size
    && options.recordDeferredTeleportPatches !== false
  ) {
    deferredManagedTeleportPatches.set(scopeId, patches);
  }
  if (options.flushDeferredTeleports !== false) {
    replayDeferredManagedTeleportPatches(flushDeferredManagedTeleports());
  }
  if (needsLazyImageActivation) {
    initializeManagedMediaContent();
  }
  if (needsActiveLinkSync) syncActiveLinks(document);
  if (needsDelegatedEventRegistration) registerDelegatedEventsFromDom(document);
  if (pendingClientChildren.size > 0) void mountClientChildren(document);
  if (clientChildRoots.size > 0) releaseDetachedClientChildren();
}

// A block wrapped in a comment range keeps the parent's fallthrough attributes in a comment in front of its
// start marker, because the range has no wrapper element to hold them and that comment sits outside the range
// the patch replaces. The markup carries no attributes of its own, so they are put on the root here, the same way
// data-rx-fall does it for a span block.
function blockRangeFallthrough(range, value) {
  const previous = range && range.start ? range.start.previousSibling : null;
  if (!previous || previous.nodeType !== 8 || !previous.data.startsWith("rx-fall:")) return value;
  if (typeof value !== "string" || value.indexOf("<") < 0) return value;
  let attrs = null;
  try { attrs = JSON.parse(decodeURIComponent(previous.data.slice("rx-fall:".length))); } catch (error) { return value; }
  if (!Array.isArray(attrs) || attrs.length === 0) return value;
  return injectAttrsIntoEachRoot(value, attrs);
}

// Per-handler modifiers and locals for one event name, read off the element the event was delegated from. Modifiers are
// "|"-separated (a single handler writes none), and the locals attribute is parsed whole: a local's value is arbitrary
// text, so a separator inside it would lose them all.
function readEventEntries(target, eventName) {
  const each = target.getAttribute("data-rx-mod-" + eventName + "-each");
  const raw = each !== null ? each : (target.getAttribute("data-rx-mod-" + eventName) || "");
  let parsed = [];
  try {
    parsed = JSON.parse(target.getAttribute("data-rx-locals-" + eventName) || "[]");
  } catch {
    parsed = [];
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return [
    raw ? raw.split("|").map((entry) => entry.split(",").map((modifier) => modifier.trim()).filter(Boolean)) : [],
    list.map((entry) => (entry && typeof entry === "object" ? entry : {}))
  ];
}

// A parent's listener for an event the child's root already listens to is merged into the root's attribute, not
// dropped: the root's entries keep their place and the parent's are appended, with the per-entry modifier list and
// the locals list joined in the same order. Dropping them was silent - no error, no warning, no handler.
function mergeClientRootEventAttrs(open, attrs) {
  const pattern = /\sdata-rx-on-([\w:-]+)="[^"]*"/g;
  const names = [];
  for (let match = pattern.exec(open); match; match = pattern.exec(open)) names.push(match[1]);
  // The parent's attributes are read out of one text, the root's out of the open tag: both are attribute text.
  const parentText = " " + attrs.join(" ");
  const value = function (name, from) {
    const found = new RegExp("\\s" + name + '="([^"]*)"').exec(from);
    return found ? found[1] : "";
  };
  const set = function (name, text) {
    const found = new RegExp("\\s" + name + '="[^"]*"');
    const next = open.replace(found, " " + name + '="' + text + '"');
    open = next === open ? open + " " + name + '="' + text + '"' : next;
  };
  const pad = function (count, separator) {
    return new Array(count).fill(separator === "|" ? "" : "{}").join(separator);
  };
  const taken = {};
  for (const name of names) {
    const rootOn = value("data-rx-on-" + name, open);
    const parentOn = value("data-rx-on-" + name, parentText);
    if (!parentOn) continue;
    const rootCount = rootOn.split(" ").length;
    const parentCount = parentOn.split(" ").length;
    // An entry with no list of its own still holds its place: the dispatcher reads these lists by index, so a side
    // that wrote none is padded rather than dropped.
    const rootEach = value("data-rx-mod-" + name + "-each", open) || value("data-rx-mod-" + name, open) || pad(rootCount, "|");
    const parentEach = value("data-rx-mod-" + name + "-each", parentText) || value("data-rx-mod-" + name, parentText) || pad(parentCount, "|");
    const locals = [value("data-rx-locals-" + name, open) || pad(rootCount, ","), value("data-rx-locals-" + name, parentText) || pad(parentCount, ",")]
      .map((text) => text.replace(/^\[/, "").replace(/\]$/, ""))
      .join(",");
    const union = (rootEach + "|" + parentEach).match(/prevent|passive|stop/g) || [];
    set("data-rx-on-" + name, rootOn + " " + parentOn);
    if (rootEach || parentEach) set("data-rx-mod-" + name + "-each", rootEach + "|" + parentEach);
    if (union.length) set("data-rx-mod-" + name, [...new Set(union)].join(","));
    if (/[^{},]/.test(locals)) set("data-rx-locals-" + name, "[" + locals + "]");
    taken[name] = 1;
  }
  const rest = attrs.filter((attr) => !taken[attr.slice(8).split("=")[0].replace(/^(on|locals|mod)-/, "").replace(/-each$/, "")]);
  return { open: open, rest: rest };
}

// Puts the parent's attributes on the first element of html (a component's root). class and style are merged
// (the element's own first), id/aria-*/data-* replace, and a listener the root already has is merged: the element's
// own entries first, the parent's appended after them.
// Every root a v-for renders takes the parent's attributes: the block holds one element per item and each of them is a
// root of the component. The wrapper carries data-rx-fall, so a re-render puts them back on all of them again.
function injectAttrsIntoEachRoot(html, attrs) {
  let out = "";
  let index = 0;
  while (index < html.length) {
    const start = html.indexOf("<", index);
    const name = start < 0 ? null : /^<([A-Za-z][\w:-]*)/.exec(html.slice(start, start + 40));
    if (!name) return out + html.slice(index);
    const tag = name[1].toLowerCase();
    let end;
    if (VOID_ELEMENTS.has(tag)) {
      const gt = html.indexOf(">", start);
      end = gt < 0 ? -1 : gt + 1;
    } else {
      // Count nested elements of the same name, so a wrapper inside a wrapper does not end one early. Attribute values
      // are escaped, so a "<" inside one is never read as a tag.
      const open = "<" + tag;
      const close = "</" + tag;
      let depth = 0;
      let at = start;
      end = -1;
      while (at < html.length) {
        const nextOpen = html.indexOf(open, at);
        const nextClose = html.indexOf(close, at);
        if (nextClose < 0) break;
        if (nextOpen >= 0 && nextOpen < nextClose) {
          depth += 1;
          at = nextOpen + open.length;
        } else {
          depth -= 1;
          if (depth === 0) { end = html.indexOf(">", nextClose) + 1; break; }
          at = nextClose + close.length;
        }
      }
    }
    if (end < 0) return out + html.slice(index);
    const element = html.slice(start, end);
    // A child placeholder is not a root of this component: it stands in for one, and the component it stands for puts
    // the attributes on its own root when it mounts. Writing them here would put them on a span that never reaches the
    // page, and the first paint would then disagree with every re-render after it.
    out += html.slice(index, start) + (element.indexOf("data-rx-child=") >= 0 ? element : injectAttrsIntoHtml(element, attrs));
    index = end;
  }
  return out;
}

function injectAttrsIntoHtml(html, attrs) {
  const start = html.indexOf("<");
  if (start < 0 || html.slice(0, start).trim().length > 0 || !/[A-Za-z]/.test(html.charAt(start + 1))) return html;
  const end = html.indexOf(">", start);
  if (end < 0) return html;
  const openTag = html.slice(start, end);
  const rootMerged = mergeClientRootEventAttrs(openTag, attrs);
  const kept = rootMerged.rest;
  if (kept.length === 0) return html.slice(0, start) + rootMerged.open + html.slice(end);
  let open = rootMerged.open;
  const extra = [];
  for (const attr of kept) {
    const eq = attr.indexOf("=");
    const name = eq < 0 ? attr : attr.slice(0, eq);
    const value = eq < 0 ? "" : attr.slice(eq + 2, attr.length - 1);
    const existing = new RegExp("\\s" + name.replace(/[^\w-]/g, "\\$&") + '="([^"]*)"').exec(open);
    if (existing && (name === "class" || name === "style")) {
      const joined = name === "style" ? trimClientTrailingSemicolonAndSpace(existing[1]) + ";" + value : existing[1] + " " + value;
      open = open.replace(existing[0], " " + name + '="' + joined + '"');
    } else if (existing && (name === "id" || name.startsWith("aria-") || (name.startsWith("data-") && !name.startsWith("data-rx-")))) {
      open = open.replace(existing[0], " " + attr);
    } else if ((name === "data-rx-fc-static" || name === "data-rx-fs-static") && !open.includes(" data-rx-attr-")) {
      // only remembered when the child's root has dynamic attributes of its own
    } else if (!(name.startsWith("data-v-") && open.includes(" " + name + "="))) {
      extra.push(attr);
    }
  }
  html = html.slice(0, start) + open + html.slice(end);
  if (extra.length === 0) return html;
  const end2 = start + open.length;
  const cut = html.charAt(end2 - 1) === "/" ? end2 - 1 : end2;
  return html.slice(0, cut) + " " + extra.join(" ") + html.slice(cut);
}

// A parent's dynamic class or style on a component tag lives on the child's root next to the child's own. The root
// keeps the value last applied (data-rx-fc-<scope>-<id>, data-rx-fs-<scope>-<id>): take that part out, put the new one in.
// Splits style text at ";" but not inside quotes or parentheses, so url(data:image/png;base64,...) stays whole.
function splitStyleDeclarations(text) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (quote) { if (char === "\\") i++; else if (char === quote) quote = ""; continue; }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth++;
    else if (char === ")" && depth > 0) depth--;
    else if (char === ";" && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function patchFallthroughAttribute(element, attr, markerName, value) {
  const previous = element.getAttribute(markerName) || "";
  // "false" is absent only for a boolean attribute name; for everything else it is the value, as on the server.
  const next = value == null || isFalseBooleanAttributeValue(attr, value) ? "" : String(value);
  // Work on the attribute text and take out the last occurrence only, so a parent value that repeats something the
  // child's root has of its own (class "c", color: red) leaves the child's own in place, like the server render.
  if (attr === "class") {
    const tokens = (element.getAttribute("class") || "").split(/\s+/).filter(Boolean);
    previous.split(/\s+/).filter(Boolean).forEach((token) => {
      const at = tokens.lastIndexOf(token);
      if (at >= 0) tokens.splice(at, 1);
    });
    next.split(/\s+/).filter(Boolean).forEach((token) => tokens.push(token));
    if (tokens.length === 0) element.removeAttribute("class");
    else element.setAttribute("class", tokens.join(" "));
  } else {
    const declarations = splitStyleDeclarations(element.getAttribute("style") || "");
    const nameOf = (part) => part.split(":")[0].trim().toLowerCase();
    splitStyleDeclarations(previous).map(nameOf).filter(Boolean).forEach((name) => {
      for (let i = declarations.length - 1; i >= 0; i--) {
        if (nameOf(declarations[i]) === name) { declarations.splice(i, 1); break; }
      }
    });
    splitStyleDeclarations(next).filter((part) => part.indexOf(":") > 0).forEach((part) => declarations.push(part));
    if (declarations.length === 0) element.removeAttribute("style");
    else element.setAttribute("style", declarations.join("; "));
  }
  element.setAttribute(markerName, next);
}

// The child's own class or style was just written over the attribute: put back what the parent of this component
// tag applied (static part and the last applied dynamic values), after the child's own, like the server render.
function restoreFallthroughContribution(element, attr) {
  const prefix = attr === "class" ? "data-rx-fc-" : "data-rx-fs-";
  const parts = [];
  for (const item of Array.from(element.attributes)) {
    if (item.name.indexOf(prefix) === 0 && item.value) parts.push(item.value);
  }
  if (parts.length === 0) return;
  const own = element.getAttribute(attr) || "";
  element.setAttribute(attr, attr === "class" ? [own].concat(parts).join(" ").trim().replace(/\s+/g, " ") : (own ? own.replace(/;\s*$/, "") + "; " : "") + parts.join("; "));
}

function evaluateExpression(expression, scope, locals) {
  if (scope && scope.__rx_expressions && scope.__rx_expressions[expression]) {
    return scope.__rx_expressions[expression](scope, locals);
  }
  return Function("scope", "locals", "with (scope) { with (locals) { return (" + expression + "); } }")(scope, locals);
}

function serializeRefs(refs) {
  const output = Object.create(null);
  for (const [key, ref] of Object.entries(refs)) {
    output[key] = ref.value;
  }
  return output;
}

const warnedNonSerializableProps = new Set();

function warnNonSerializablePropOnce(label) {
  if (warnedNonSerializableProps.has(label)) return;
  warnedNonSerializableProps.add(label);
  console.warn(
    "[resux] " + label + " must be JSON serializable. The server refuses this prop; the client keeps the value and compares it by its parts, so a page that sends it will fail on the server render.",
  );
}

function isNonSerializablePropValue(value) {
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") return true;
  return findUnserializableCollection(value, "$", new Set()) !== undefined;
}

function serializeProps(props) {
  const output = {};
  for (const [key, value] of Object.entries(props)) {
    // Dev only, and a warning rather than a throw: a prop the server would refuse is a mistake the developer should
    // hear about while building, but a client that accepted it yesterday must not start throwing today.
    if (isClientDevMode() && isNonSerializablePropValue(value)) warnNonSerializablePropOnce('prop "' + key + '"');
    output[key] = value;
  }
  return output;
}

// How a template value becomes text. This is the client mirror of stringifyValue in src/runtime/index.ts: the two
// must stay identical, and tests/raw-text-fold.test.ts ("the fold and the single-binding path render the same text")
// is what fails when one of them moves. Objects render as indented JSON here, which is a rendering detail, not a
// promised API shape.
function stringifyValue(value) {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) || isPlainDisplayObject(value)) {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function isPlainDisplayObject(value) {
  if (!value || typeof value !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function stringifyAttributeValue(name, value) {
  if (name === "class") {
    return stringifyClassValue(value);
  }

  if (name === "style") {
    return stringifyStyleValue(value);
  }

  return stringifyValue(value);
}

function stringifyClassValue(value) {
  if (!value) {
    return "";
  }

  if (Array.isArray(value)) {
    return value.map(stringifyClassValue).filter(Boolean).join(" ");
  }

  if (typeof value === "object") {
    return Object.entries(value)
      .filter(([, active]) => Boolean(active))
      .map(([className]) => className)
      .join(" ");
  }

  return String(value);
}

function stringifyStyleValue(value) {
  if (!value) {
    return "";
  }

  if (typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value)
      .filter(([, styleValue]) => styleValue !== null && styleValue !== undefined && styleValue !== false)
      .map(([name, styleValue]) => kebabCaseStyleName(name) + ":" + String(styleValue))
      .join(";");
  }

  return String(value);
}

function kebabCaseStyleName(value) {
  return value.replace(/[A-Z]/g, (match) => "-" + match.toLowerCase());
}

const allowedHtmlTags = new Set([
  "a", "abbr", "b", "blockquote", "br", "code", "dd", "del", "div", "dl", "dt", "em",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "li", "ol", "p",
  "pre", "s", "span", "strong", "sub", "sup", "table", "tbody", "td", "th", "thead",
  "tr", "u", "ul"
]);
const htmlTagsWithRemovedContent = new Set(["script", "style", "iframe", "object", "embed", "svg", "math", "template"]);
const allowedGlobalHtmlAttrs = new Set(["class", "id", "title", "role"]);
const allowedHtmlAttrsByTag = {
  a: new Set(["href", "target", "rel"]),
  img: new Set(["src", "alt", "width", "height", "loading"]),
  td: new Set(["colspan", "rowspan"]),
  th: new Set(["colspan", "rowspan", "scope"])
};

function sanitizeHtml(value) {
  let html = stringifyValue(value);
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of htmlTagsWithRemovedContent) {
    html = html.replace(new RegExp("<" + tag + "\\b[^>]*>[\\s\\S]*?<\\/" + tag + ">", "gi"), "");
    html = html.replace(new RegExp("<\\/?" + tag + "\\b[^>]*>", "gi"), "");
  }
  return html.replace(/<\/?([A-Za-z][A-Za-z0-9:-]*)\b([^>]*)>/g, (full, rawTag, rawAttrs) => {
    const tag = rawTag.toLowerCase();
    if (!allowedHtmlTags.has(tag)) {
      return "";
    }
    if (full.startsWith("</")) {
      return "</" + tag + ">";
    }
    const attrs = sanitizeHtmlAttributes(tag, rawAttrs);
    const attrText = attrs.length ? " " + attrs.join(" ") : "";
    return "<" + tag + attrText + ">";
  });
}

function sanitizeHtmlAttributes(tag, rawAttrs) {
  const attrs = [];
  const allowedForTag = allowedHtmlAttrsByTag[tag] ?? new Set();
  const attrPattern = /([^\s"'=<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
  let match;
  let hasRel = false;
  let opensBlankTarget = false;
  while ((match = attrPattern.exec(rawAttrs))) {
    const name = match[1].toLowerCase();
    if (name.startsWith("on") || name === "style" || name === "srcdoc") {
      continue;
    }
    if (!allowedGlobalHtmlAttrs.has(name) && !allowedForTag.has(name) && !name.startsWith("aria-")) {
      continue;
    }
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if ((name === "href" || name === "src") && !isSafeHtmlUrl(value)) {
      continue;
    }
    if (name === "target" && value === "_blank") {
      opensBlankTarget = true;
    }
    if (name === "rel") {
      hasRel = true;
    }
    attrs.push(name + '="' + escapeAttribute(value) + '"');
  }
  if (tag === "a" && opensBlankTarget && !hasRel) {
    attrs.push('rel="noopener noreferrer"');
  }
  return attrs;
}

function isSafeHtmlUrl(value) {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return true;
  }
  try {
    const url = new URL(trimmed, "https://resux.local");
    return ["http:", "https:", "mailto:", "tel:"].includes(url.protocol);
  } catch {
    return false;
  }
}

function normalizeAsyncDataError(error) {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message
    };
  }
  return {
    name: "Error",
    message: String(error)
  };
}

const unserializableCollectionTags = new Set(["[object Map]", "[object Set]", "[object WeakMap]", "[object WeakSet]"]);

// JSON.stringify turns a Map, Set, WeakMap or WeakSet into {} without complaining, so a collection created in the
// browser would reach the resume payload as an empty object and the data would be gone with no warning. Same rule
// and same message as the server copy in src/runtime/index.ts.
function findUnserializableCollection(value, path, seen) {
  if (!value || typeof value !== "object") return undefined;
  const tag = Object.prototype.toString.call(value);
  if (unserializableCollectionTags.has(tag)) {
    return tag.slice(8, -1) + " at " + path;
  }
  if (seen.has(value)) return undefined;
  seen.add(value);
  const toJSON = value.toJSON;
  if (typeof toJSON === "function") {
    const result = toJSON.call(value);
    return result === value ? undefined : findUnserializableCollection(result, path, seen);
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findUnserializableCollection(value[index], path + "[" + index + "]", seen);
      if (found) return found;
    }
    return undefined;
  }
  for (const key of Object.keys(value)) {
    const found = findUnserializableCollection(value[key], path + "." + key, seen);
    if (found) return found;
  }
  return undefined;
}

function assertJsonSerializable(value, label) {
  // undefined is not a serialisation failure: JSON has no undefined, so a value that was never set is simply
  // absent from the payload. Rejecting it made a factory-less useState(key) and a handler that returns nothing
  // report an error the server never reported for the same component. Same rule as the server copy.
  if (value === undefined) {
    return;
  }
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    throw new Error(label + " must be JSON serializable.");
  }
  try {
    JSON.stringify(value);
  } catch {
    throw new Error(label + " must be JSON serializable.");
  }
  const collection = findUnserializableCollection(value, "$", new Set());
  if (collection) {
    throw new Error(label + " must be JSON serializable: it holds a " + collection + ". Use a plain object or array.");
  }
}

function isClientDevMode() {
  if (!isClientRuntime()) {
    return false;
  }
  return Boolean(import.meta && import.meta.env && import.meta.env.DEV) || Boolean(window.__RESUX_DEV_RELOAD__);
}

// Mirrors the server's assertJsonSerializable checks for client-created state
// and event locals, but only in dev so production pays no extra serialization.
function assertJsonSerializableInDev(value, label) {
  if (isClientDevMode()) {
    assertJsonSerializable(value, label);
  }
}

function createClientStateValue(key, factory) {
  const value = factory?.();
  assertJsonSerializableInDev(value, 'useState("' + key + '")');
  return value;
}

function cloneJsonSerializable(value, label) {
  assertJsonSerializable(value, label);
  return JSON.parse(JSON.stringify(value));
}

function setSerializableRecordValue(record, key, value) {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replaceAll('"', "&quot;");
}

// A page that opted into resume-at-load can boot two ways. With an inline resume bootstrap, that bootstrap owns the
// resume and calls back into this module. Without one (an eager page with lazy media or teleports, or a page whose
// only client work is its own scopes), this module is the only code that runs, so it resumes here instead of waiting
// for the visitor's first interaction. This runs as soon as the module executes, which is already past DOMContentLoaded
// on a deferred module. The inline bootstrap's data block is the discriminator: exactly one path runs.
function resumePageScopesAtLoadIfMarked() {
  if (typeof document.getElementById !== "function" || document.getElementById("__rxb")) {
    return;
  }
  const marked = typeof document.querySelector === "function"
    ? document.querySelector('[data-rx-resume-at-load="true"]')
    : null;
  if (!marked || !marked.hasAttribute("data-rx-page")) {
    return;
  }
  const boot = () => void resumePageScopesAtLoad();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
}

installResux();
resumePageScopesAtLoadIfMarked();
`;

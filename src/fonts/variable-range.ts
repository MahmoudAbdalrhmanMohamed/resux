/**
 * Whether a Google family can be served as one variable face over a weight range.
 *
 * A family requested without a `wght` axis gets a single static face at the family's default weight, so every other
 * weight on the page renders at that weight: bold text is not bold, and at 700 the same string measures 2.91% narrower
 * than the variable face renders it. Requesting the range fixes that, but the range is only valid for a variable
 * family: `css2?family=Playfair+Display+SC:wght@100..900` answers 400, and a 400 on the stylesheet link means the family
 * does not load at all, which is worse than the defect. So the range is probed rather than assumed, once per family per
 * build, and a family that does not answer 200 keeps the bare request it had before.
 */
import { fetchResuxGuardedUrl } from "../security/guarded-fetch.js";
export const VARIABLE_WEIGHT_RANGE = "100..900";

/** A browser user agent, so the probe reads the same response a browser would ask for. */
const PROBE_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const probeTimeoutMs = 4000;
const probes = new Map<string, Promise<VariableWeightProbe>>();

/** Google's css2 family segment for a name, which encodes a space as `+` rather than `%20`. */
export function googleFamilySegment(family: string): string {
  return encodeURIComponent(family).replaceAll("%20", "+").replaceAll("'", "%27");
}

export function variableRangeProbeUrl(family: string): string {
  return `https://fonts.googleapis.com/css2?family=${googleFamilySegment(family)}:wght@${VARIABLE_WEIGHT_RANGE}&display=swap`;
}

/** Drops the per-build probe caches. Tests call it between cases. */
export function resetVariableRangeProbes(): void {
  probes.clear();
  stylesheetProbes.clear();
}

/** The stylesheet URL a Google-hosted family is linked from at runtime, for the query the build will use. */
export function googleStylesheetUrl(query: string): string {
  return `https://fonts.googleapis.com/css2?family=${query}&display=swap`;
}

export interface GoogleStylesheetProbe {
  /** Whether Google served a stylesheet for this exact query, which is the URL the page will request. */
  served: boolean;
  /** Whether Google answered at all. A probe that could not reach Google is not evidence about the family. */
  reachable: boolean;
}

const stylesheetProbes = new Map<string, Promise<GoogleStylesheetProbe>>();

/**
 * Whether Google serves the stylesheet a Google-hosted family would be linked from at runtime. A family the project
 * declared and this build did not self-host is delivered by that link, so whether the link answers decides whether the
 * declaration can be honoured at all: a 400 there is a name Google does not serve, and the page would fall back to a
 * system font with nothing said. A probe that cannot reach Google is not evidence either way, and says so.
 */
export async function probeGoogleStylesheet(query: string): Promise<GoogleStylesheetProbe> {
  const key = query.trim().toLowerCase();
  const cached = stylesheetProbes.get(key);
  if (cached) {
    return cached;
  }
  const probe = (async () => {
    try {
      const probed = await fetchResuxGuardedUrl(new URL(googleStylesheetUrl(query)), {
        protocols: ["https:"],
        maxBytes: 256 * 1024,
        timeoutMs: probeTimeoutMs,
        noun: "Font stylesheet probe",
        accept: "text/css",
        headers: { "user-agent": PROBE_USER_AGENT },
      });
      return { served: probed.response.ok, reachable: true };
    } catch {
      return { served: false, reachable: false };
    }
  })();
  stylesheetProbes.set(key, probe);
  return probe;
}

/**
 * Sorts the Google-hosted families a build declared into the ones Google does not serve (the declaration cannot be
 * honoured, and the page would fall back to a system font) and the ones the build could not check (Google did not
 * answer, which is not the project's problem and must not stop it). Pure, so the rule is testable without the network.
 */
export function classifyDeclaredGoogleFamilies(
  families: Array<{ name: string; probe: GoogleStylesheetProbe }>,
): { unserved: string[]; unchecked: string[] } {
  const unserved: string[] = [];
  const unchecked: string[] = [];
  for (const family of families) {
    if (!family.probe.reachable) {
      unchecked.push(family.name);
    } else if (!family.probe.served) {
      unserved.push(family.name);
    }
  }
  return { unserved, unchecked };
}

export interface VariableWeightProbe {
  /** The range the family serves as one variable face, or null when it does not serve one. */
  range: string | null;
  /** Whether Google answered at all. A probe that could not reach Google is not evidence about the family. */
  reachable: boolean;
}

/**
 * The weight range this family serves as one variable face. `range: null, reachable: true` is a static family, which
 * keeps the bare request it had before; `reachable: false` is a probe that could not reach Google, and the caller says
 * so rather than letting a network problem look like a font that has no variable face.
 */
export async function probeVariableWeightRange(family: string): Promise<VariableWeightProbe> {
  const key = family.trim().toLowerCase();
  const cached = probes.get(key);
  if (cached) {
    return cached;
  }
  const probe = (async () => {
    try {
      // Through the shared guard: the probe URL is a constant today, but a redirect is a hop like any other and the
      // guard re-validates every hop, refuses a scheme change and refuses a private address. The probe's own body is a
      // stylesheet nobody here needs, so the cap is small and the body is discarded.
      const probed = await fetchResuxGuardedUrl(new URL(variableRangeProbeUrl(family)), {
        protocols: ["https:"],
        maxBytes: 256 * 1024,
        timeoutMs: probeTimeoutMs,
        noun: "Font probe",
        accept: "text/css",
        headers: { "user-agent": PROBE_USER_AGENT },
      });
      const response = probed.response;
      if (!response.ok) {
        return { range: null, reachable: true };
      }
      const css = (probed.body ?? Buffer.alloc(0)).toString("utf8");
      // A variable family answers with a range descriptor; a static family that somehow answers 200 carries a single
      // weight and must not be requested as a range.
      return { range: /font-weight:\s*100\s+900\b/.test(css) ? VARIABLE_WEIGHT_RANGE : null, reachable: true };
    } catch {
      return { range: null, reachable: false };
    }
  })();
  probes.set(key, probe);
  return probe;
}

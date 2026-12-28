import { RESUX_I18N_STRATEGIES } from "../../src/i18n/shared.js";

// The client runtime is a hand-copied second implementation of rules the server owns: the locale path rules, the image
// URL builder, and whatever gets copied next. Each copy has drifted at least once - the locale prefix case on 28 Dec
// 2026, the provider name case the same day - and both were found by a person reading two files, not by a check.
//
// This is the durable half: a surface is declared here once, the cases it is compared over are generated from the
// server's own declared sets rather than typed by hand, and tests/client-server-parity.test.ts runs the comparison.
// A rule copied into the client runtime gets an entry here, which is the rule that keeps the next copy honest.

export type ParitySurface = {
  /** The function in src/runtime/client-source that re-implements the server rule. */
  clientFunction: string;
  /** The server function it has to agree with, for the failure message. */
  serverFunction: string;
  /** Why this surface exists, in one line. */
  reason: string;
  /** How many cases the generator produces, so a test can assert it ran the whole matrix. */
  caseCount: () => number;
};

/**
 * Locale path inputs, grouped by the shape each one exercises. The strategies come from RESUX_I18N_STRATEGIES, so a
 * strategy added to the framework is compared here without anyone remembering to add it.
 */
export const LOCALE_PATH_INPUTS = [
  { input: "/", shape: "the root" },
  { input: "/about", shape: "a plain path" },
  { input: "about", shape: "a relative path, which has no leading slash" },
  { input: "/about/", shape: "a trailing slash" },
  { input: "//about", shape: "a doubled leading slash, which a URL parser reads as an authority" },
  { input: "///x", shape: "three leading slashes" },
  { input: "/a?x=1#y", shape: "query and hash" },
  { input: "/en/about", shape: "a configured prefix in lower case" },
  { input: "/ar/about", shape: "another configured prefix" },
  { input: "/EN/about", shape: "a configured prefix in capitals" },
  { input: "/En/About", shape: "a mixed-case prefix" },
  { input: "/AR/AR/about", shape: "a repeated prefix" },
  { input: "/PT-BR/about", shape: "a segment that is not a configured code" },
  { input: "", shape: "an empty target" },
] as const;

export const LOCALE_PATH_TARGETS = ["en", "ar"] as const;

export function localePathCaseCount(): number {
  return RESUX_I18N_STRATEGIES.length * LOCALE_PATH_INPUTS.length * LOCALE_PATH_TARGETS.length;
}

/**
 * Provider names, grouped by the shape each one exercises. The configured key is lowercase on purpose: it is what an
 * app writes, and the question is whether every spelling of it reaches the same provider.
 */
export const IMAGE_PROVIDER_NAMES = [
  { name: undefined, shape: "no per-call name, so the configured one applies" },
  { name: "", shape: "an empty per-call name" },
  { name: "cdn", shape: "the configured key as written" },
  { name: "CDN", shape: "the configured key in capitals" },
  { name: "Cdn", shape: "the configured key in mixed case" },
  { name: " cdn ", shape: "the configured key with surrounding space" },
  { name: "nowhere", shape: "a name nothing configures" },
] as const;

export function imageProviderCaseCount(): number {
  return IMAGE_PROVIDER_NAMES.length;
}

export const PARITY_SURFACES: ParitySurface[] = [
  {
    clientFunction: "buildClientLocalePath",
    serverFunction: "buildLocalePath",
    reason: "the locale path rules are copied into the client, and disagreed on an uppercase prefix",
    caseCount: localePathCaseCount,
  },
  {
    clientFunction: "createClientImageBuilder",
    serverFunction: "buildResuxImageURL",
    reason: "the image URL builder is copied into the client, and disagreed on an uppercase provider name",
    caseCount: imageProviderCaseCount,
  },
];

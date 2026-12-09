import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * The marker a build writes into an artifact it produced without running the Halal report pass.
 *
 * The programmatic compiler API (`buildProject`) is a supported way to build an app and it never scans or writes
 * a report. Without a record of that, a start or preview cannot tell "this artifact was never scanned" apart from
 * "this artifact's report is gone", and the only ways to answer were to refuse every such artifact (which broke
 * documented builds) or to tolerate a missing report for everyone (which made deleting the report the cheapest
 * way past a blocked verdict). The build records the fact in the artifact instead, and the start guard refuses a
 * missing report that has no such record.
 *
 * What this does not do: with no signing secret configured, nothing on disk distinguishes a forged marker from a
 * real one. Configuring RESUX_HALAL_REPORT_SIGNING_SECRET closes that, because a process that authenticates
 * reports refuses a never-scanned artifact outright.
 */
export const UNSCANNED_MARKER_FILE = "halal-report.unscanned.json";

export interface UnscannedMarker {
  writtenBy: string;
  createdDate: string;
}

export function unscannedMarkerPath(outDir: string): string {
  return path.join(outDir, UNSCANNED_MARKER_FILE);
}

export function writeUnscannedMarker(outDir: string, writtenBy: string): void {
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true });
  }
  const marker = {
    schemaVersion: 1,
    scanned: false,
    writtenBy,
    createdDate: new Date().toISOString(),
  };
  writeFileSync(unscannedMarkerPath(outDir), `${JSON.stringify(marker, null, 2)}\n`, "utf8");
}

/**
 * A build that writes a report is a scanned build: the marker of an earlier unscanned build in the same output
 * directory would otherwise outlive the fact it records.
 */
export function clearUnscannedMarker(outDir: string): void {
  rmSync(unscannedMarkerPath(outDir), { force: true });
}

/** The marker, or undefined when there is none or it does not say what a marker has to say. */
export function readUnscannedMarker(outDir: string): UnscannedMarker | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(unscannedMarkerPath(outDir), "utf8"));
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }
  const marker = parsed as Record<string, unknown>;
  if (marker.scanned !== false) {
    return undefined;
  }
  if (typeof marker.writtenBy !== "string" || marker.writtenBy.trim() === "") {
    return undefined;
  }
  if (typeof marker.createdDate !== "string" || !Number.isFinite(Date.parse(marker.createdDate))) {
    return undefined;
  }
  return { writtenBy: marker.writtenBy, createdDate: marker.createdDate };
}

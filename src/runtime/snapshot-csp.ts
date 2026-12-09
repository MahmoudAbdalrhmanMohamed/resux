import { getSnapshotCspHash } from "./snapshot.js";

/**
 * The `script-src` hash source of the snapshot program, for an app that runs Resux under a strict
 * Content-Security-Policy with no `'unsafe-inline'` and no per-request nonce:
 *
 *   script-src 'self' ${getSnapshotCspHash()}
 *
 * The program text is identical on every page that declares a snapshot entry, so one hash covers all of them. A build
 * where neither the app nor any page declares anything emits no program and needs no hash. The hash changes when the
 * program changes (a framework upgrade), so compute it from the installed version instead of copying it by hand.
 */
export { getSnapshotCspHash };

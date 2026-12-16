/**
 * The subpath the generated nitro.config.ts imports `defineNitroConfig` from.
 *
 * Nitro loads that file from the app root, so a bare "nitropack/config" in it has to be resolvable from the app root.
 * An isolated installer (pnpm, or any strict layout) keeps nitropack under the framework's own node_modules where the
 * app root cannot see it, and the failure is not a missing package: nitropack's "./config" export carries only the
 * `import` condition, so the CJS resolution jiti uses for the config fails with ERR_PACKAGE_PATH_NOT_EXPORTED before
 * the module is looked for. Importing this subpath instead resolves through the app's resuxjs install, which is always
 * visible, and this module is resolved from inside the framework where nitropack is a dependency.
 *
 * The value is nitropack's own `defineNitroConfig`, which is the identity function: it exists so a config file is
 * type-checked, and Nitro normalises the object it returns. It is not imported here as a re-export because nitropack's
 * type declarations add a global `$fetch` that collides with the one Resux declares for app code, and importing the
 * subpath would pull that declaration into this project. The behaviour is pinned to nitropack's own by
 * tests/nitro-config-framework-import.test.ts, which fails if that function ever stops returning its argument.
 */
export function defineNitroConfig<T>(config: T): T {
  return config;
}

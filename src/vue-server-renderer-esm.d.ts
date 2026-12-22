/**
 * The ESM build of the Vue server renderer, named by its own path in ./vue-server-renderer.ts so the CommonJS build's
 * `require("@vue/compiler-ssr")` never loads. The package publishes types for its root entry only, and the two entries
 * export the same API, so the types come from there.
 */
declare module "@vue/server-renderer/dist/server-renderer.esm-bundler.js" {
  export * from "vue/server-renderer";
}

/**
 * The runtime-only Vue build, named by its own path so a package entry or an exports map cannot answer with the full
 * build. Same reason as ./vue-server-renderer-esm.d.ts.
 */
declare module "vue/dist/vue.runtime.esm-bundler.js" {
  export * from "vue";
}

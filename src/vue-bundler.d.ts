// The bundler build of vue ships no declarations of its own; its public API is vue's own, so the subpath re-export
// below is typed from the package's main entry.
declare module "vue/dist/vue.runtime.esm-bundler.js" {
  export * from "vue";
}

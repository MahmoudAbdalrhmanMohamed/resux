/**
 * The vue/server-renderer the island's server chunk imports, named through the framework for the same reason as
 * ./vue-runtime: the chunk is loaded by the built server from the app root, which an isolated installer cannot resolve
 * "vue/server-renderer" from.
 */
/**
 * `vue/server-renderer`'s exports map answers the `node` condition before `import`, so under Node it resolves to
 * `dist/server-renderer.cjs.prod.js`, whose first lines `require("@vue/compiler-ssr")`. That single require is why a
 * deployed function needed the whole Vue compiler to render one island. The ESM build carries no such require, so the
 * renderer is named by its own path and the compiler stays a build-time package.
 */
export * from "@vue/server-renderer/dist/server-renderer.esm-bundler.js";

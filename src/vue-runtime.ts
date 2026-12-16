/**
 * The vue the island's server chunk imports, named through the framework.
 *
 * The chunk is imported by the built server at request time, so a bare "vue" in it has to resolve from the app root,
 * and an isolated installer's app root has no vue: the island then fails and is served client-only. Resolving vue to an
 * absolute path instead would put the build machine's directory into the artifact, which breaks the moment the output
 * moves. A specifier that resolves through the app's own resuxjs install is the one shape that works in both cases, so
 * the island build rewrites its "vue" imports to this subpath.
 *
 * The runtime bundler build, not the package entry: the entry is the CommonJS build that carries the template compiler,
 * which nothing in Resux uses at runtime and which costs about 52 KB gzipped per island.
 */
export * from "vue/dist/vue.runtime.esm-bundler.js";

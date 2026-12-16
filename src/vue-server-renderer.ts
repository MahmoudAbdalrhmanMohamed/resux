/**
 * The vue/server-renderer the island's server chunk imports, named through the framework for the same reason as
 * ./vue-runtime: the chunk is loaded by the built server from the app root, which an isolated installer cannot resolve
 * "vue/server-renderer" from.
 */
export * from "vue/server-renderer";

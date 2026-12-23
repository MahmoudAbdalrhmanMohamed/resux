<script setup lang="ts">
// A deep Vue path in a page: the client build aliases "vue", and a string-keyed alias also matched "vue/..." and
// rewrote this into <...>/vue.runtime.esm-bundler.js/dist/..., which fails the build with UNLOADABLE_DEPENDENCY.
import { ref } from "vue/dist/vue.runtime.esm-bundler.js";

const count = ref(2);
</script>

<template>
  <main><h1>Deep vue</h1><span>count: {{ count }}</span></main>
</template>

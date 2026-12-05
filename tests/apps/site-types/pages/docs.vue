<script setup lang="ts">
useSeoMeta({ title: "Docs", description: "Documentation.", ogType: "website" })
const docs = {"intro": "Introduction text for the docs page. Introduction text for the docs page. Introduction text for the docs page. Introduction text for the docs page. Introduction text for the docs page. Introduction text for the docs page. Introduction text for the docs page. Introduction text for the docs page. ", "install": "Install steps for the docs page. Install steps for the docs page. Install steps for the docs page. Install steps for the docs page. Install steps for the docs page. Install steps for the docs page. Install steps for the docs page. Install steps for the docs page. ", "usage": "Usage guide for the docs page. Usage guide for the docs page. Usage guide for the docs page. Usage guide for the docs page. Usage guide for the docs page. Usage guide for the docs page. Usage guide for the docs page. Usage guide for the docs page. ", "api": "API reference for the docs page. API reference for the docs page. API reference for the docs page. API reference for the docs page. API reference for the docs page. API reference for the docs page. API reference for the docs page. API reference for the docs page. "}
const keys = Object.keys(docs)
const active = ref('intro')
function pick(k: string) { active.value = k }
</script>

<template>
  <main><h1>Docs</h1><nav><button v-for="k in keys" :key="k" @click="pick(k)">{{ k }}</button></nav><section><h2>{{ active }}</h2><p>{{ docs[active] }}</p></section></main>
</template>

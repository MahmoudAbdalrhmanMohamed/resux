<script setup lang="ts">
useSeoMeta({ title: "Portfolio", description: "Portfolio gallery.", ogType: "website" })
const items = [{"id": 1, "title": "Work 1"}, {"id": 2, "title": "Work 2"}, {"id": 3, "title": "Work 3"}, {"id": 4, "title": "Work 4"}, {"id": 5, "title": "Work 5"}, {"id": 6, "title": "Work 6"}]
</script>

<template>
  <main><h1>Portfolio</h1><div class="card" v-for="g in items" :key="g.id"><ResuxImg src="/img/hero.png" alt="Work" width="1200" height="800" style="max-width:360px;height:auto" widths="480,800,1200" sizes="(min-width: 768px) 30vw, 90vw" format="webp" quality="80" loading="lazy" /><p>{{ g.title }}</p></div></main>
</template>

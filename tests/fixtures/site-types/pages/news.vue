<script setup lang="ts">
useSeoMeta({ title: "News", description: "News feed.", ogType: "website" })
const { data: newsData, pending: newsPending, error: newsError } = await useAsyncData("news", ({ signal }) => $fetch<any[]>("/api/news", { signal }))
const newsRows = computed(() => newsData.value ?? [])
const cat = ref('all')
function setCat(c: string) { cat.value = c }
const shown = computed(() => newsRows.value.filter((n: any) => cat.value === 'all' || n.cat === cat.value))
</script>

<template>
  <main><h1>News</h1><nav><button @click="setCat('all')">all</button><button @click="setCat('world')">world</button><button @click="setCat('tech')">tech</button><button @click="setCat('sport')">sport</button></nav>
    <p rx-if="newsPending">Loading</p><p rx-if="newsError">Failed to load</p>
    <article class="card" v-for="n in shown" :key="n.id"><h3>{{ n.title }}</h3><p>{{ n.summary }}</p></article></main>
</template>

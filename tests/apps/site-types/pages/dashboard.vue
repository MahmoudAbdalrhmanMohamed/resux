<script setup lang="ts">
useSeoMeta({ title: "Dashboard", description: "Dashboard.", ogType: "website", robots: "noindex" })
const { data: accountsData, pending: accountsPending, error: accountsError } = await useAsyncData("accounts", ({ signal }) => $fetch<any[]>("/api/accounts", { signal }))
const accountsRows = computed(() => accountsData.value ?? [])
const range = ref('7d')
function setRange(r: string) { range.value = r }
const totalMrr = computed(() => accountsRows.value.reduce((s: number, r: any) => s + r.mrr, 0))
</script>

<template>
  <main><h1>Dashboard</h1><div><button @click="setRange('7d')">7d</button><button @click="setRange('30d')">30d</button><span>Range {{ range }}</span></div>
    <p rx-if="accountsPending">Loading</p><p rx-if="accountsError">Failed to load</p>
    <p>MRR {{ totalMrr }}</p><table><thead><tr><th>Name</th><th>Plan</th><th>MRR</th><th>Status</th></tr></thead><tbody><tr v-for="r in accountsRows" :key="r.id"><td>{{ r.name }}</td><td>{{ r.plan }}</td><td>{{ r.mrr }}</td><td>{{ r.status }}</td></tr></tbody></table></main>
</template>

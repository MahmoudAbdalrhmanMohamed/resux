<script setup lang="ts">
useSeoMeta({ title: "Admin", description: "Admin table.", ogType: "website", robots: "noindex" })
const { data: usersData, pending: usersPending, error: usersError } = await useAsyncData("users", ({ signal }) => $fetch<any[]>("/api/users", { signal }))
const usersRows = computed(() => usersData.value ?? [])
const q = ref('')
const removed = ref<number[]>([])
const flipped = ref<number[]>([])
function remove(id: number) { removed.value = [...removed.value, id] }
function flip(id: number) { flipped.value = flipped.value.includes(id) ? flipped.value.filter((x) => x !== id) : [...flipped.value, id] }
const shown = computed(() => usersRows.value.filter((u: any) => !removed.value.includes(u.id) && u.name.includes(q.value)))
</script>

<template>
  <main><h1>Admin</h1><input v-model="q" aria-label="Search users" placeholder="search"><p rx-if="usersPending">Loading</p><p rx-if="usersError">Failed to load</p><table><thead><tr><th>Name</th><th>Email</th><th>On</th><th></th></tr></thead><tbody><tr v-for="u in shown" :key="u.id"><td>{{ u.name }}</td><td>{{ u.email }}</td><td><button @click="flip(u.id)">{{ flipped.includes(u.id) ? !u.on : u.on }}</button></td><td><button @click="remove(u.id)">Delete</button></td></tr></tbody></table></main>
</template>

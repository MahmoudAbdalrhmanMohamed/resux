<script setup lang="ts">
useSeoMeta({ title: "Landing", description: "Landing page.", ogType: "website" })
const email = ref('')
const sent = ref(false)
function submit() { if (email.value.includes('@')) { sent.value = true } }
</script>

<template>
  <main><h1>Fast sites, zero hydration</h1><p>Hero copy for the landing page.</p><input v-model="email" aria-label="Email" placeholder="you@example.com"><button @click="submit">Join</button><p rx-if="sent">Thanks, {{ email }}</p></main>
</template>

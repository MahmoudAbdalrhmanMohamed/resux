<script setup lang="ts">
useSeoMeta({ title: "Sign in", description: "Sign in.", ogType: "website", robots: "noindex" })
const email = ref('')
const password = ref('')
const done = ref(false)
const problem = computed(() => !email.value.includes('@') ? 'Enter a valid email' : password.value.length < 8 ? 'Password needs 8 characters' : '')
function submit() { if (!problem.value) { done.value = true } }
</script>

<template>
  <main><h1>Sign in</h1><input v-model="email" placeholder="email"><input v-model="password" type="password" placeholder="password"><button @click="submit">Sign in</button><p>{{ problem }}</p><p rx-if="done">Signed in</p></main>
</template>

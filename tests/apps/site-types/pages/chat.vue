<script setup lang="ts">
useSeoMeta({ title: "Chat", description: "Chat.", ogType: "website", robots: "noindex" })
const messages = ref([{ id: 1, from: 'bot', text: 'Hello' }, { id: 2, from: 'me', text: 'Hi there' }])
const draft = ref('')
function send() { if (draft.value) { messages.value = [...messages.value, { id: messages.value.length + 1, from: 'me', text: draft.value }]; draft.value = '' } }
</script>

<template>
  <main><h1>Chat</h1><div class="card" v-for="m in messages" :key="m.id"><strong>{{ m.from }}</strong> {{ m.text }}</div><input v-model="draft" aria-label="Message" placeholder="message"><button @click="send">Send</button></main>
</template>

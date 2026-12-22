<script setup lang="ts">
import { ref } from "vue";
defineProps<{ label: string }>();
const count = ref(1);
</script>

<template>
  <div class="checkout-form"><span>checkout: {{ label }} {{ count }}</span></div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { RxButton, RxInput } from "resuxjs/ui";
defineProps<{ label: string }>();
const count = ref(1);
</script>

<template>
  <div class="store-checkout">
    <span>store: {{ label }} {{ count }}</span>
    <RxInput name="email" label="Email" />
    <RxButton type="button">Pay</RxButton>
  </div>
</template>

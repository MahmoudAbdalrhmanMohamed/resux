<script setup lang="ts">
useSeoMeta({ title: "Shop", description: "Shop grid.", ogType: "website" })
const products = [{"id": 1, "name": "Product 1", "price": 17}, {"id": 2, "name": "Product 2", "price": 24}, {"id": 3, "name": "Product 3", "price": 31}, {"id": 4, "name": "Product 4", "price": 38}, {"id": 5, "name": "Product 5", "price": 45}, {"id": 6, "name": "Product 6", "price": 52}, {"id": 7, "name": "Product 7", "price": 59}, {"id": 8, "name": "Product 8", "price": 66}, {"id": 9, "name": "Product 9", "price": 73}, {"id": 10, "name": "Product 10", "price": 80}, {"id": 11, "name": "Product 11", "price": 87}, {"id": 12, "name": "Product 12", "price": 94}]
const cart = ref<number[]>([])
const total = computed(() => cart.value.reduce((s, id) => s + (products.find((p) => p.id === id)?.price ?? 0), 0))
function add(id: number) { cart.value = [...cart.value, id] }
</script>

<template>
  <main><h1>Shop</h1><p>Cart: {{ cart.length }} items, total {{ total }}</p>
    <div class="card" v-for="p in products" :key="p.id"><strong>{{ p.name }}</strong> <span>{{ p.price }}</span> <button @click="add(p.id)">Add</button></div></main>
</template>

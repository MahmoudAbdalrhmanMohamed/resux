<script setup lang="ts">
import { useI18n } from "resuxjs/i18n"
useSeoMeta({ title: "i18n", description: "Localized page.", ogType: "website" })
const i18n = useI18n()
</script>

<template>
  <main><h1>{{ i18n.t("demo.title") }}</h1><p>{{ i18n.t("demo.subtitle") }}</p><p>{{ i18n.t("demo.currentLocale", { locale: i18n.locale.value }) }}</p><nav><ResuxLink :to="i18n.switchLocalePath('en')">English</ResuxLink> <ResuxLink :to="i18n.switchLocalePath('ar')">العربية</ResuxLink></nav></main>
</template>

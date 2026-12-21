<template>
  <nav class="resux-locale-switcher" :aria-label="label ?? 'Language'">
    <ul>
      <li v-for="entry in locales" :key="entry.code">
        <a
          :href="switchLocalePath(entry.code)"
          :hreflang="entry.code"
          :lang="entry.code"
          :dir="entry.dir"
          :aria-current="isCurrent(entry.code) ? 'true' : undefined"
        >{{ entry.name }}</a>
      </li>
    </ul>
  </nav>
</template>

<script setup lang="ts">
// The link to another locale is the module's own answer, never a string the template builds: the strategy decides
// whether the default locale carries a prefix, so a hand-built "/ar" + path would be wrong under "prefix" and wrong
// for the default locale under "prefix_except_default".
defineProps<{
  label?: string;
}>();

const { locale, locales } = useI18n();
const switchLocalePath = useSwitchLocalePath();

function isCurrent(code: string): boolean {
  return locale.value === code;
}
</script>

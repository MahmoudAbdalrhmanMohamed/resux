// Fixture pages and components for scripts/test-browser.mjs, written into the scaffolded app.
export const fixtureFiles = {
  "components/BtNamedCounter.vue": "<script setup lang=\"ts\">\nconst count = useState('count', () => typeof window === 'undefined' ? 41 : 0)\nfunction bump() { count.value++ }\n</script>\n<template><button @click=\"bump\">{{ count }}</button></template>\n",
  "pages/bt-named-state.vue": "<template>\n  <main><div id=\"first\"><BtNamedCounter /></div><div id=\"second\"><BtNamedCounter /></div></main>\n</template>\n",
  "server/api/bt-filter.get.ts": "export default defineEventHandler((event) => ({ tag: event.query.tag, keep: event.query.keep }));\n",
  "pages/bt-query.vue": "<script setup lang=\"ts\">\nconst result = useState('result', () => '')\nconst { data: first } = await useFetch('/api/bt-filter?keep=yes', { query: { tag: 'one' } })\nconst { data: second } = await useFetch('/api/bt-filter?keep=yes', { query: { tag: 'two' } })\nasync function search() {\n  const value = await $fetch('/api/bt-filter?keep=yes', { query: { tag: ['three & four', 'five'] } })\n  result.value = value.tag.join(',') + ':' + value.keep\n}\n</script>\n<template>\n  <main>\n    <p id=\"filters\">{{ first.tag }}:{{ second.tag }}</p>\n    <button id=\"search\" @click=\"search\">search</button>\n    <p id=\"result\">{{ result }}</p>\n  </main>\n</template>\n",
  "components/BtProp.vue": "<script setup lang=\"ts\">\nconst props = defineProps<{ n: number, label: string }>()\nconst c = ref(0)\nfunction bump() { c.value++ }\n</script>\n<template><div class=\"pc\"><span class=\"pn\">{{ props.n }}-{{ props.label }}</span><button class=\"pb\" @click=\"bump\">{{ c }}</button></div></template>\n",
  "pages/bt-snapshot.vue": "<script setup lang=\"ts\">\n// Scope state, not a local ref: the seed writes the resumed scope state, so a page whose count is a ref the\n// component owns has nothing for the seed to write and cannot tell the feature from its absence.\nconst count = useState('count', () => 1)\nfunction buy() { count.value++ }\ndefinePageMeta({ snapshot: [{ key: 'bt-cart', path: 'count', target: '#badge' }] })\n</script>\n<template>\n  <main>\n    <span id=\"badge\">{{ count }}</span>\n    <button id=\"buy\" @click=\"buy\">buy</button>\n  </main>\n</template>\n",
  "pages/bt-snapshot-ref.vue": "<script setup lang=\"ts\">\n// The same declaration on a value the component owns as a plain ref. A ref is not serialized into the payload, so this\n// page records what the seed does when the resumed scope state carries nothing for it.\nconst count = ref(1)\nfunction buy() { count.value++ }\ndefinePageMeta({ snapshot: [{ key: 'bt-cart', path: 'count', target: '#badge' }] })\n</script>\n<template>\n  <main>\n    <span id=\"badge\">{{ count }}</span>\n    <button id=\"buy\" @click=\"buy\">buy</button>\n  </main>\n</template>\n",
  "pages/bt-props.vue": "<script setup lang=\"ts\">\nconst show = ref(false)\nconst n = ref(1)\nconst items = ref([{ id: 1, name: 'a' }, { id: 2, name: 'b' }])\nfunction toggle() { show.value = !show.value }\nfunction inc() { n.value++ }\n</script>\n<template>\n  <main>\n    <button id=\"t\" @click=\"toggle\">toggle</button>\n    <button id=\"i\" @click=\"inc\">inc</button>\n    <div id=\"x\"><BtProp v-if=\"show\" :n=\"n\" label=\"solo\" /></div>\n    <div id=\"l\"><BtProp v-for=\"it in items\" :key=\"it.id\" :n=\"n\" :label=\"it.name\" /></div>\n  </main>\n</template>\n",
  "components/BtBadge.vue": "<script setup lang=\"ts\">\nconst n = ref(0)\nfunction inc() { n.value++ }\n</script>\n<template><span class=\"badge\"><b>badge</b> <button class=\"bb\" @click=\"inc\">{{ n }}</button></span></template>\n",
  "components/BtCard.vue": "<script setup lang=\"ts\">\nconst n = ref(0)\nfunction inc() { n.value++ }\n</script>\n<template><section class=\"card\"><button class=\"cb\" @click=\"inc\">{{ n }}</button><slot /></section></template>\n",
  "components/BtEmitter.vue": "<script setup lang=\"ts\">\nconst emit = defineEmits(['bump'])\nconst n = ref(0)\nfunction go() { n.value++; emit('bump', n.value) }\n</script>\n<template>\n  <button class=\"em\" @click=\"go\">go {{ n }}</button>\n</template>\n",
  "components/BtLister.vue": "<script setup lang=\"ts\">\nconst items = ref([{ id: 1, name: 'a' }, { id: 2, name: 'b' }])\nconst n = ref(0)\nfunction bump() { n.value++ }\n</script>\n<template>\n  <section class=\"ls\"><header class=\"hd\"><slot name=\"header\" :count=\"n\">Default header</slot></header><button class=\"bump\" @click=\"bump\">bump</button><ul v-if=\"n >= 0\"><li v-for=\"it in items\" :key=\"it.id\"><slot :item=\"it\" :n=\"n\">none</slot></li></ul><footer class=\"ft\"><slot name=\"footer\">Default footer</slot></footer></section>\n</template>\n",
  "components/BtPanel.vue": "<script setup lang=\"ts\">\nconst open = ref(true)\nfunction flip() { open.value = !open.value }\n</script>\n<template>\n  <section class=\"pn\"><button class=\"pf\" @click=\"flip\">flip</button><div v-if=\"open\" class=\"pb\"><slot /></div></section>\n</template>\n",
  "components/BtPlain.vue": "<template><span class=\"plain\">plain</span></template>\n",
  "pages/bt-dynamic.vue": "<script setup lang=\"ts\">\nconst which = ref('BtBadge')\nfunction swap() { which.value = which.value === 'BtBadge' ? 'BtCard' : 'BtBadge' }\n</script>\n<template>\n  <main>\n    <button id=\"s\" @click=\"swap\">swap</button>\n    <div id=\"dyn\"><component :is=\"which\" /></div>\n  </main>\n</template>\n",
  "pages/bt-emit.vue": "<script setup lang=\"ts\">\nconst total = ref(0)\nconst show = ref(false)\nfunction onBump(v) { total.value = total.value + 10 }\nfunction toggle() { show.value = !show.value }\n</script>\n<template>\n  <main>\n    <p id=\"total\">total={{ total }}</p>\n    <button id=\"t\" @click=\"toggle\">toggle</button>\n    <div id=\"ssr\"><BtEmitter @bump=\"onBump\" /></div>\n    <div id=\"cond\"><BtEmitter v-if=\"show\" @bump=\"onBump\" /></div>\n  </main>\n</template>\n",
  "pages/bt-flip.vue": "<script setup lang=\"ts\">\nconst label = ref('hello')\n</script>\n<template>\n  <main><div id=\"x\"><BtPanel><em>{{ label }}</em></BtPanel></div></main>\n</template>\n",
  "pages/bt-native.vue": "<script setup lang=\"ts\">\nconst count = ref(0)\nconst show = ref(false)\nconst items = ref([1, 2])\nfunction inc() { count.value++ }\nfunction toggle() { show.value = !show.value }\nfunction pick(id: number) { count.value += id * 10 }\n</script>\n<template>\n  <main><div id=\"x\"><p class=\"c\">{{ count }}</p><BtPlain class=\"top\" @click=\"inc\" /><button class=\"t\" @click=\"toggle\">t</button><BtPlain v-if=\"show\" class=\"blk\" @click.stop=\"inc\" /><BtPlain v-for=\"i in items\" :key=\"i\" class=\"it\" @click=\"pick(i)\" /></div></main>\n</template>\n",
  "pages/bt-slots.vue": "<script setup lang=\"ts\">\nconst label = ref('L')\nfunction inc() { label.value += '!' }\n</script>\n<template>\n  <main><div id=\"x\"><button class=\"pin\" @click=\"inc\">inc</button><BtLister><template #header=\"{ count }\"><b>H:{{ label }}:{{ count }}</b></template><template v-slot:default=\"{ item, n }\"><i>{{ item.name }}-{{ n }}-{{ label }}</i></template></BtLister></div></main>\n</template>\n",
  "composables/useEchoTitle.ts": "import { useState } from 'resuxjs/runtime'\nexport function useEchoTitle() {\n  return useState('echo-title', () => 'seed')\n}\n",
  // v-model on a ref a composable returned. The compiler cannot classify the local by its initializer name, so this page
  // typed into the input and printed the model: before, the handler assigned to the const binding and the model never
  // changed, and the input rendered the ref object as its value.
  "composables/useEchoStudio.ts": "import { useState } from 'resuxjs/runtime'\nexport function useEchoStudio() {\n  return useState('echo-studio', () => ({ label: 'seed' }))\n}\n",
  "pages/bt-vmodel-ref.vue": "<script setup lang=\"ts\">\nimport { useEchoTitle } from '../composables/useEchoTitle'\nconst title = useEchoTitle()\n</script>\n<template>\n  <main>\n    <input id=\"m\" v-model=\"title\" />\n    <span id=\"echo\">{{ title }}</span>\n  </main>\n</template>\n",
  // v-model on a member of a ref a composable returned: the write has to reach the object the ref holds, and the input
  // has to read the property off that object rather than off the ref. Both halves are visible here - the input's value
  // and the echo - because a write that lands while the read stays undefined looks like a working field until a reload.
  "pages/bt-vmodel-ref-member.vue": "<script setup lang=\"ts\">\nimport { useEchoStudio } from '../composables/useEchoStudio'\nconst studio = useEchoStudio()\n</script>\n<template>\n  <main>\n    <input id=\"m\" v-model=\"studio.label\" />\n    <span id=\"echo\">{{ studio.label }}</span>\n  </main>\n</template>\n",
  // A handler whose argument is a ref a composable returned. The page records whether the handler received the ref
  // object or the value, because a handler that ran is not a handler that ran with the right argument: before, this
  // click wrote "ref-object" while every other control on the page worked.
  "pages/bt-handler-ref.vue": "<script setup lang=\"ts\">\nimport { useEchoTitle } from '../composables/useEchoTitle'\nconst title = useEchoTitle()\nconst seen = ref('none')\nconst seenObject = ref('none')\nfunction record(value: unknown) {\n  seen.value = isRef(value) ? 'ref-object' : 'value:' + String(value)\n}\nfunction recordObject(value: { title: unknown }) {\n  seenObject.value = isRef(value.title) ? 'ref-object' : 'value:' + String(value.title)\n}\n</script>\n<template>\n  <main>\n    <button id=\"r\" @click=\"record(title)\">record</button>\n    <span id=\"seen\">{{ seen }}</span>\n    <button id=\"ro\" @click=\"recordObject({ title })\">record object</button>\n    <span id=\"seen-object\">{{ seenObject }}</span>\n  </main>\n</template>\n",
  "pages/bt-vif.vue": "<script setup lang=\"ts\">\nconst show = ref(false)\nconst label = ref('one')\nfunction toggle() { show.value = !show.value }\nfunction rename() { label.value = label.value + '!' }\n</script>\n<template>\n  <main>\n    <button id=\"t\" @click=\"toggle\">toggle</button>\n    <button id=\"r\" @click=\"rename\">rename</button>\n    <div id=\"ssr\"><BtCard><em class=\"s\">{{ label }}</em></BtCard></div>\n    <div id=\"cond\"><BtCard v-if=\"show\"><em class=\"s\">{{ label }}</em></BtCard></div>\n  </main>\n</template>\n",
};

// Fixtures for scripts/test-browser-components.mjs: pages whose behaviour is only visible in a browser, plus the slow
// endpoint they navigate to. The player's clip is a real 160x90 H.264 file at tests/fixtures/media/clip.mp4, copied
// in by the harness, because a video that cannot decode cannot prove that it did.
export const componentFixtureFiles = {
  // Every page carries one client-owned value, because a page with no client work ships no runtime at all and the
  // router that makes a navigation client-side is part of that runtime. The button is what a check clicks first, to
  // load the runtime the way a visitor does before following a link.
  "pages/bc-plain.vue": `<script setup lang="ts">
const warm = ref(0)
</script>
<template>
  <main>
    <h1 id="title">plain</h1>
    <button id="warm" @click="warm++">{{ warm }}</button>
    <a id="to-video" href="/bc-video">video</a>
    <a id="to-slow" href="/bc-slow">slow</a>
    <a id="to-slow-indicator" href="/bc-slow-indicator">slow with an indicator</a>
    <a id="to-brief" href="/bc-brief">brief</a>
    <a id="to-quality" href="/bc-quality">quality</a>
  </main>
</template>
`,
  "pages/bc-video.vue": `<script setup lang="ts">
const warm = ref(0)
</script>
<template>
  <main>
    <h1 id="video-title">video</h1>
    <button id="warm" @click="warm++">{{ warm }}</button>
    <div id="player"><ResuxVideo src="/fixtures/clip.mp4" controls /></div>
    <a id="to-plain" href="/bc-plain">plain</a>
  </main>
</template>
`,
  // The request is the point: it outlives the router, so a mark that only follows the router drops while the page is
  // still filling in. 1200ms is long enough to sample and short enough to keep the suite quick.
  "pages/bc-slow.vue": `<script setup lang="ts">
const warm = ref(0)
const { data, pending } = useFetch("/api/slow")
</script>
<template>
  <main>
    <h1 id="slow-title">slow</h1>
    <button id="warm" @click="warm++">{{ warm }}</button>
    <p id="slow-state">{{ pending ? "pending" : (data ? "loaded" : "empty") }}</p>
  </main>
</template>
`,
  // The same page with the element an app ships itself, which the runtime adopts instead of drawing its own bar.
  // A request short enough that the mark appears and then has to stay on screen for its minimum time: with a 120ms
  // show delay and a 260ms request, the bar is up for about 140ms of work and has to remain for 300ms.
  "pages/bc-brief.vue": `<script setup lang="ts">
const warm = ref(0)
const { data, pending } = useFetch("/api/brief")
</script>
<template>
  <main>
    <h1 id="brief-title">brief</h1>
    <button id="warm" @click="warm++">{{ warm }}</button>
    <p id="brief-state">{{ pending ? "pending" : (data ? "loaded" : "empty") }}</p>
  </main>
</template>
`,
  "server/api/brief.get.ts": `export default defineEventHandler(async () => {
  await new Promise((resolve) => setTimeout(resolve, 260))
  return { value: "brief-data" }
})
`,
  // Two renditions, named as files rather than as transform parameters: a quality list of bare numbers makes the
  // player point at /__resux/video?quality=..., which is a server-side transcode and needs ffmpeg on the machine
  // serving the app. The check is about the player following the selection, so it should not also depend on a
  // transcoder being installed: on a runner without one that endpoint answers 501 and the element never gets media.
  "pages/bc-quality.vue": `<script setup lang="ts">
const warm = ref(0)
const qualities = [
  { id: "360p", label: "360p", src: "/fixtures/clip.mp4", type: "video/mp4" },
  { id: "720p", label: "720p", src: "/fixtures/clip-720.mp4", type: "video/mp4" },
]
</script>
<template>
  <main>
    <h1 id="quality-title">quality</h1>
    <button id="warm" @click="warm++">{{ warm }}</button>
    <div id="player"><ResuxVideo src="/fixtures/clip.mp4" controls :qualities="qualities" /></div>
  </main>
</template>
`,
  "pages/bc-slow-indicator.vue": `<script setup lang="ts">
const warm = ref(0)
const { data, pending } = useFetch("/api/slow")
</script>
<template>
  <main>
    <h1 id="slow-title">slow</h1>
    <button id="warm" @click="warm++">{{ warm }}</button>
    <p id="slow-state">{{ pending ? "pending" : (data ? "loaded" : "empty") }}</p>
    <ResuxLoadingIndicator />
  </main>
</template>
`,
  "server/api/slow.get.ts": `export default defineEventHandler(async () => {
  await new Promise((resolve) => setTimeout(resolve, 1200))
  return { value: "slow-data" }
})
`,
  // The composable form of a state ref, which the compiler cannot classify from the initializer and therefore reads
  // through `unref`. The button carries that member read inside an inline handler, which only works while the handler
  // is emitted inside the setup, after the destructure that supplies `unref`.
  "composables/useStudio.ts": `import { useState } from "resuxjs/runtime";
export function useStudio() {
  return useState("bc-studio", () => ({ label: "composable-label" }));
}
`,
  // The interactive half of the UI package, mounted the way an app mounts it: one island, the real components, no
  // shims. Everything here is a behaviour that only exists once Vue is running in a browser - a trigger that opens on
  // Enter, a tooltip that follows the pointer, a field that takes a paste - so the checks in
  // scripts/test-browser-components.mjs can drive it the way a visitor does.
  "islands/vue/BcUi.vue": `<script setup lang="ts">
import { ref } from "vue";
import { RxAccordion, RxButton, RxModal, RxPopover, RxTooltip, RxVerificationCode } from "resuxjs/ui";

const popoverOpen = ref(false);
const modalOpen = ref(false);
const code = ref("");
const completed = ref("none");
</script>
<template>
  <div id="ui-island">
    <RxPopover id="ui-pop" :open="popoverOpen" @update:open="popoverOpen = $event">
      <template #trigger><RxButton>Details</RxButton></template>
      <p id="ui-pop-body">Popover body</p>
    </RxPopover>

    <RxTooltip id="ui-tip" text="Copy link" placement="bottom">
      <button id="ui-tip-target" type="button">Copy</button>
    </RxTooltip>

    <RxAccordion id="ui-acc" title="Shipping">
      <p id="ui-acc-body">Arrives in 3 days</p>
    </RxAccordion>

    <RxButton id="ui-open-modal" @click="modalOpen = true">Open modal</RxButton>
    <RxModal id="ui-modal" :open="modalOpen" title="Confirm" @update:open="modalOpen = $event">
      <p>Are you sure?</p>
    </RxModal>

    <RxVerificationCode id="ui-otp" v-model="code" :length="4" @complete="completed = $event" />
    <p id="ui-otp-model">{{ code }}</p>
    <p id="ui-otp-complete">{{ completed }}</p>
  </div>
</template>
`,
  "pages/bc-ui.vue": `<script setup lang="ts">
const warm = ref(0);
</script>
<template>
  <main>
    <h1 id="ui-title">ui</h1>
    <button id="warm" @click="warm++">{{ warm }}</button>
    <VueIsland name="BcUi" trigger="visible" />
  </main>
</template>
`,
  "pages/bc-composable-ref.vue": `<script setup lang="ts">
import { useStudio } from "../composables/useStudio";
const studio = useStudio();
const inline = useState("bc-inline-state", () => ({ label: "inline-label" }));
const fromComposable = useState("bc-from-composable", () => "none");
const fromInline = useState("bc-from-inline", () => "none");
function recordComposable(value: string) { fromComposable.value = value; }
function recordInline(value: string) { fromInline.value = value; }
</script>
<template>
  <main>
    <h1 id="cr-title">composable ref</h1>
    <span id="cr-label">{{ studio.label }}</span>
    <span id="cr-inline-label">{{ inline.label }}</span>
    <span id="cr-seen">{{ fromComposable }}</span>
    <span id="cr-seen-inline">{{ fromInline }}</span>
    <button id="cr-read" @click="recordComposable(studio.label)">read</button>
    <button id="cr-read-inline" @click="recordInline(inline.label)">read inline</button>
  </main>
</template>
`,
};

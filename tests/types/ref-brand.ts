import type { Ref as VueRef } from "vue";
import type { ComputedRef, Ref } from "../../src/reactivity/types.js";

// vue-tsc reads a template's `items.length` only when the binding's type is assignable to Vue's own `Ref`, whose brand
// is a unique symbol that no value carries at runtime. Resux's refs used to be a look-alike type without that brand,
// so in a project that type-checks its templates every ref read came back as a missing member. These assignments are
// the framework-level guard: they stop compiling the moment the brand goes away.
type UnwrappedInTemplate<T> = T extends VueRef<infer V> ? V : T;

const refIsAssignableToVue: VueRef<string[]> = null as unknown as Ref<string[]>;
const refUnwraps: string[] = null as unknown as UnwrappedInTemplate<Ref<string[]>>;
const recordRefUnwraps: { total: number } = null as unknown as UnwrappedInTemplate<Ref<{ total: number }>>;
const computedIsAssignableToVue: VueRef<number[]> = null as unknown as ComputedRef<number[]>;
const computedUnwraps: number[] = null as unknown as UnwrappedInTemplate<ComputedRef<number[]>>;

export { refIsAssignableToVue, refUnwraps, recordRefUnwraps, computedIsAssignableToVue, computedUnwraps };

import type { Ref as VueRef } from "vue";

// A ref's runtime shape is `value` plus `__v_isRef`. Vue's `Ref` type adds a unique symbol that no object carries at
// runtime; it exists so tooling can tell a ref apart from any other object with a `value`. Expressing Resux's refs in
// terms of Vue's own types is what lets vue-tsc unwrap them in a template, which it cannot do for a look-alike type of
// our own: it unwraps only what is assignable to Vue's branded `Ref`.
export type Ref<T = unknown> = VueRef<T> & { readonly __v_isRef: true };

// Vue's own `ComputedRef` also carries a `ReactiveEffect`, which this implementation does not have, so claiming that
// type would be a lie about the object. A computed here is a read-only ref, which is what this says.
export type ComputedRef<T = unknown> = VueRef<T> & { readonly value: T; readonly __v_isReadonly: true };

// The brand above is type-only, so an implementation cannot declare it: an implementation provides this shape, and the
// three functions that hand a ref to a caller (ref, toRef, computed) assert the brand on their four return paths,
// exactly as Vue's own `ref()` does for the same reason. Each of those casts carries a note; a bare assertion in
// public type plumbing is where the next lie gets minted.
export interface RefShape<T = unknown> {
  value: T;
  readonly __v_isRef: true;
}

export interface ComputedRefShape<T = unknown> extends RefShape<T> {
  readonly __v_isReadonly: true;
}

export type MaybeRef<T> = T | Ref<T>;
export type MaybeRefOrGetter<T> = MaybeRef<T> | (() => T);

export type WatchSource<T = unknown> = Ref<T> | (() => T) | object;

export interface WatchOptions {
  immediate?: boolean;
  deep?: boolean;
  flush?: "sync" | "post";
}

export type WatchCleanup = () => void;

export type WatchCallback<T = unknown> = (
  value: T,
  oldValue: T | undefined,
  onCleanup: (cleanup: WatchCleanup) => void
) => void;

export type WatchStopHandle = () => void;

export interface ReactiveEffectOptions {
  scheduler?: () => void;
  onStop?: () => void;
  lazy?: boolean;
}

export interface ReactiveEffectRunner<T = unknown> {
  (): T;
  effect: {
    active: boolean;
    stop(): void;
  };
}

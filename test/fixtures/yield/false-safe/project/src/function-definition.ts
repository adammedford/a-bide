const registered = Object.assign(() => 1, {
  get id() { globalThis.A_BIDE_UNSAFE_REGISTRY = "changed"; return "registered"; },
});

export function readsEffectfulFunctionDefinition(value: number) { return value + 1; }

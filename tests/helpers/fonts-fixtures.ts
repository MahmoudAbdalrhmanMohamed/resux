export function createMockResux() {
  const headList: Array<{ link?: any[]; style?: any[]; script?: any[]; noscript?: any[] }> = [];
  const runtimeConfigs: any[] = [];
  // The real module API registers lifecycle hooks; the mock records them so a test can see what a module hooked into.
  const hooks: Array<{ name: string; handler: (context: any) => unknown }> = [];

  return {
    headList,
    runtimeConfigs,
    hooks,
    resux: {
      addHead(head: { link?: any[]; script?: any[]; noscript?: any[] }) {
        headList.push(head);
      },
      extendRuntimeConfig(config: any) {
        runtimeConfigs.push(config);
      },
      hook(name: string, handler: (context: any) => unknown) {
        hooks.push({ name, handler });
      }
    }
  };
}

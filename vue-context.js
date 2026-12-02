/** Runs in the page's MAIN world: Vue instances are not visible to isolated scripts. */
(() => {
  document.addEventListener('__va_component_request__', (event) => {
    const el = event.target;
    const requestId = el?.getAttribute?.('data-va-component-request');
    if (!requestId) return;
    let node = el;
    let instance = null;
    let version = null;
    while (node && !instance) {
      instance = node.__vueParentComponent || node.__vue__;
      if (instance) version = node.__vueParentComponent ? 3 : 2;
      node = node.parentElement;
    }
    let context = null;
    if (instance) {
      const components = [];
      const seen = new Set();
      let current = instance;
      while (current && components.length < 12 && !seen.has(current)) {
        seen.add(current);
        const options = version === 3 ? current.type : current.$options;
        const file = typeof options?.__file === 'string' ? options.__file : null;
        const name = options?.name || options?.__name || options?._componentTag ||
          (file ? file.split('/').pop().replace(/\.vue$/, '') : null);
        components.push({
          name: typeof name === 'string' ? name.slice(0, 200) : 'Anonymous',
          file: file ? file.slice(0, 1000) : null,
        });
        current = version === 3 ? current.parent : current.$parent;
      }
      const props = version === 3 ? instance.props : instance.$options?.propsData;
      const isNuxt = version === 3 ? !!instance.appContext?.app?.$nuxt : !!instance.$nuxt;
      context = { framework: 'Vue ' + version, isNuxt, components, propNames: Object.keys(props || {}).slice(0, 50) };
    }
    window.postMessage({ type: '__VA_COMPONENT_RESULT__', requestId, context }, '*');
  });
})();

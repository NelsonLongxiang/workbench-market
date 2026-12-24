// 第三方组件打成一个大块（vendor，两兆多），文件名按内容算。它的内容里有两样是跟着我们自己的代码变的：模块的先后（谁先引用谁）、
// 导出的名字（按导出的先后编的短号）。于是改一行页面它就换一个名字，每上线一批，每个人的浏览器都要把它重新下载、重新编译一遍，
// 而第三方代码一个字没变（数过 28 次上线，22 次用到的第三方名字完全一样）。
// 这里把这两样固定下来：从首页走一遍打包图，看用到了哪些第三方名字，按包名排好写成一份出口，当作 vendor 块的入口。
export const VENDOR_SURFACE = '\0wm-vendor-surface';
/** 先装这几个，次序和 main.tsx 里一致；其余按名字排 */
const FIRST = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', 'react-router-dom', 'antd'];
/** CommonJS 的包没有逐个的导出，只有整个的默认导出（不写死的话，名字跟着头一个引用它的文件起的走） */
const COMMONJS = /^(react|react-dom|dayjs)(\/|$)/;

/** 出口的正文，一行一个包。names：包 → 用到的导入名 */
export function vendorSurface(names) {
  const rank = (p) => (FIRST.indexOf(p) + 1) || FIRST.length + 1;
  return [...new Set([...FIRST, ...names.keys()])].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1)).map((p) => {
    const list = [...names.get(p) ?? []].filter((n) => n === 'default' || !COMMONJS.test(p));
    const as = p.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_/, '');
    return list.length ? `export { ${list.map((n) => `${n} as ${as}__${n}`).join(', ')} } from ${JSON.stringify(p)};` : `import ${JSON.stringify(p)};`;
  }).join('\n');
}

/**
 * entry：首页的入口文件；skip：到哪些文件为止不再往下走（它们只在打开对应页面时才装，带进来就拖慢首屏）；
 * lazy：哪些包不进 vendor。
 */
export function wmVendorSurface({ entry, skip, lazy }) {
  return {
    name: 'wm-vendor-surface',
    apply: 'build',
    buildStart() { this.emitFile({ type: 'chunk', id: VENDOR_SURFACE, name: 'vendor', preserveSignature: 'allow-extension' }); },
    resolveId: (id) => (id === VENDOR_SURFACE ? id : null),
    async load(id) {
      if (id !== VENDOR_SURFACE) return null;
      const names = new Map(), seen = new Set();
      const walk = async (file) => {
        if (seen.has(file) || file.includes('/node_modules/') || skip.test(file)) return;
        seen.add(file);
        const info = await this.load({ id: file, resolveDependencies: true });
        for (const node of info.ast?.body ?? []) {
          const from = node.source?.value;
          if (typeof from !== 'string' || /^[./\0]|^@wm\/|\.css$|\?/.test(from) || lazy.test(from)) continue;
          const used = names.get(from) ?? names.set(from, new Set()).get(from);
          for (const s of node.specifiers ?? []) {
            if (s.type === 'ImportDefaultSpecifier') used.add('default');
            else if (s.type === 'ImportSpecifier') used.add(s.imported.name);
          }
        }
        await Promise.all([...info.importedIds, ...info.dynamicallyImportedIds].map(walk));
      };
      const main = await this.resolve(entry);
      if (!main) throw new Error(`找不到首页入口 ${entry}`);
      await walk(main.id);
      return vendorSurface(names);
    },
  };
}

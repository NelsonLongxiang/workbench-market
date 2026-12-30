// DSH 的组件包一装上，就把给代码上色要用的三种语言（TypeScript、Shell、JSON）的规则全编译一遍：慢一点的电脑上要四分之一秒，
// 正好砸在点开会话、等着看字的当口，而这个会话里多半用不到，或者只用到一种。不预先编译也一样能上色：哪一种头一次用到，就在那时编译那一种。
// 打包时把这两句去掉：装上就先建好（AT_ONCE）、建的时候三种都先编译一遍（ALL_THREE）。
// 上游这么做，是怕机器忙得厉害时，编译占掉了给一行上色的半秒上限，那一行的颜色只上到一半；只编译一种，离这个上限还远。
// 上游换了写法、这里认不出这两句，打包就停下来：看它还做不做这件事，改这里，或者删掉这个文件。
const PACKAGE = /\/dsh-client-ui-primitives\/lib\/index\.js$/;
const AT_ONCE = /^setTimeout\(\(\) => \{\s*highlighter\(\);\s*\}, 0\)\.unref\?\.\(\);$/gm;
const ALL_THREE = /^\tfor \(const sample of BOOT_GRAMMAR_WARMUPS\) instance\.codeToTokens\(sample\.code, \{[^}]*\}\);$/gm;

export function withoutWarmUp(code) {
  for (const said of [AT_ONCE, ALL_THREE]) {
    const found = code.match(said)?.length ?? 0;
    if (found !== 1) throw new Error(`DSH 组件包里预先编译上色规则的一句找到 ${found} 处，应该正好 1 处（${said}）：上游多半换了写法，见 web/vite-lazy-highlighter.mjs`);
    code = code.replace(said, '');
  }
  return code;
}

export function wmLazyHighlighter() {
  let met = false;
  return {
    name: 'wm-lazy-highlighter',
    apply: 'build',
    transform(code, id) {
      if (!PACKAGE.test(id)) return null;
      met = true;
      return { code: withoutWarmUp(code), map: null };
    },
    buildEnd(error) { if (!error && !met) this.error('打包时没见到 DSH 组件包（dsh-client-ui-primitives/lib/index.js）：它多半换了地方，见 web/vite-lazy-highlighter.mjs'); },
  };
}

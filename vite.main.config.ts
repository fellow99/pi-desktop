import { defineConfig } from 'vite';

/**
 * 主进程构建配置。
 * 输出名固定为 main.js（package.json 的 "main": ".vite/build/main.js"）。
 * 壳层不依赖任何原生模块；pi-web 的运行时依赖（next / @earendil-works/* / node-pty）由
 * <userData>/pi-dist 提供，不参与本构建。
 */
export default defineConfig({
  resolve: {
    // packages/plugin-host 经由 node_modules 符号链接引入；保留链接路径，使其落入 vite
    // commonjs 插件的默认 include（/node_modules/），否则真实路径 packages/… 逃出处理范围，
    // CJS 产物（exports.x = …）会被当作 ESM 解析，命名导出全部消失。
    preserveSymlinks: true,
  },
  build: {
    lib: {
      entry: 'src/main/index.ts',
      formats: ['cjs'],
      fileName: () => 'main.js',
    },
    rollupOptions: {
      external: ['electron', 'electron-squirrel-startup', 'node:*'],
    },
    emptyOutDir: false,
  },
});

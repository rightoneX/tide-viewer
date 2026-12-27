import commonjs from '@rollup/plugin-commonjs';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import terser from '@rollup/plugin-terser';
import typescript from '@rollup/plugin-typescript';

const production = !process.env.ROLLUP_WATCH;

/** @type {import('rollup').RollupOptions} */
export default {
  input: 'src/view-tide-card.ts',
  output: {
    file: 'dist/view-tide-card.js',
    format: 'iife',
    name: 'ViewTide',
    sourcemap: false,
    inlineDynamicImports: true,
    banner:
      '/*! View Tide v1.0.0 | Home Assistant tide forecast card | MIT License | Includes tz-lookup (CC0-1.0) */',
  },
  plugins: [
    nodeResolve({ browser: true }),
    commonjs(),
    typescript({
      tsconfig: './tsconfig.json',
      compilerOptions: {
        noEmit: false,
        declaration: false,
        sourceMap: false,
      },
      exclude: ['tests/**', 'dist/**'],
    }),
    production &&
      terser({
        format: {
          comments: /^!/,
        },
      }),
  ],
  watch: {
    clearScreen: false,
  },
};

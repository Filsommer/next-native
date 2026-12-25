import { defineConfig } from '@pandacss/dev'

export default defineConfig({
  include: ['./app/**/*.{js,jsx}'],
  outdir: 'styled-system',
  preflight: true,
  theme: {
    extend: {
      keyframes: { tide: { from: { opacity: 0.2 }, to: { opacity: 1 } } },
    },
  },
})

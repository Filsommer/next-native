import { defineConfig, presetWind3 } from 'unocss'

export default defineConfig({
  presets: [presetWind3({ dark: 'media' })],
  theme: {
    breakpoints: { wide: '407px' },
    animation: {
      keyframes: { tide: '{ from { opacity: 0.2 } to { opacity: 1 } }' },
      durations: { tide: '1s' },
      timingFns: { tide: 'linear' },
      counts: { tide: 'infinite' },
    },
  },
})

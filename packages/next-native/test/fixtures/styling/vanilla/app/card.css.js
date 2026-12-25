import { createVar, keyframes, style } from '@vanilla-extract/css'

const paper = createVar()
const ink = createVar()
const tide = keyframes({ from: { opacity: 0.2 }, to: { opacity: 1 } })

export const card = style({
  vars: { [paper]: '#ffffff', [ink]: '#162338' },
  display: 'flex', flexDirection: 'column', gap: 20, padding: 24,
  backgroundColor: paper, color: ink, borderRadius: 20,
  '@media': {
    '(prefers-color-scheme: dark)': { vars: { [paper]: '#22334a', [ink]: '#f1f5ff' } },
    '(min-width: 407px)': { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  },
})
export const title = style({ fontSize: 26, lineHeight: '36px', fontWeight: 700 })
export const text = style({ fontSize: 16, lineHeight: '24px' })
export const button = style({
  backgroundColor: '#006858', color: '#ffffff', height: 44, width: 104,
  fontSize: 16, fontWeight: 700, borderRadius: 12,
  ':hover': { backgroundColor: '#008477' },
  ':active': { backgroundColor: '#903638' },
})
export const signal = style({
  display: 'block', width: 44, height: 8, borderRadius: 4,
  backgroundColor: '#eb774d', animation: `${tide} 1s linear infinite alternate`,
})

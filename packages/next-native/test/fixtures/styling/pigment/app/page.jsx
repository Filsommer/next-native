import { css, keyframes } from '@pigment-css/react'
import Card from './card'

const card = css`
  --paper: #ffffff;
  --ink: #162338;
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 24px;
  background-color: var(--paper);
  color: var(--ink);
  border-radius: 20px;
  @media (prefers-color-scheme: dark) {
    --paper: #22334a;
    --ink: #f1f5ff;
  }
  @media (min-width: 407px) {
    flex-direction: row;
    justify-content: space-between;
    align-items: center;
  }
`
const title = css`
  font-size: 26px;
  line-height: 36px;
  font-weight: 700;
`
const text = css`
  font-size: 16px;
  line-height: 24px;
`
const button = css`
  background-color: #006858;
  color: #ffffff;
  height: 44px;
  width: 104px;
  font-size: 16px;
  font-weight: 700;
  border-radius: 12px;
  &:hover { background-color: #008477 }
  &:active { background-color: #903638 }
`
const tide = keyframes`
  from { opacity: 0.2 }
  to { opacity: 1 }
`
const signal = css`
  display: block;
  width: 44px;
  height: 8px;
  border-radius: 4px;
  background-color: #eb774d;
  animation: ${tide} 1s linear infinite alternate;
`

export default function Page() {
  return <Card card={card} title={title} text={text} button={button} signal={signal} />
}

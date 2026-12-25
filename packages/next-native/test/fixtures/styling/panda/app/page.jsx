import { css } from '../styled-system/css'
import Card from './card'

export default function Page() {
  return <Card
    card={css({
      '--paper': '#ffffff', '--ink': '#162338',
      '@media (prefers-color-scheme: dark)': { '--paper': '#22334a', '--ink': '#f1f5ff' },
      display: 'flex', flexDirection: 'column', gap: '20px', padding: '24px',
      backgroundColor: 'var(--paper)', color: 'var(--ink)', borderRadius: '20px',
      '@media (min-width: 407px)': { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    })}
    title={css({ fontSize: '26px', lineHeight: '36px', fontWeight: '700' })}
    text={css({ fontSize: '16px', lineHeight: '24px' })}
    button={css({
      backgroundColor: '#006858', color: '#ffffff', height: '44px', width: '104px',
      fontSize: '16px', fontWeight: '700', borderRadius: '12px',
      '&:hover': { backgroundColor: '#008477' }, '&:active': { backgroundColor: '#903638' },
    })}
    signal={css({
      display: 'block', width: '44px', height: '8px', borderRadius: '4px',
      backgroundColor: '#eb774d', animation: 'tide 1s linear infinite alternate',
    })}
  />
}

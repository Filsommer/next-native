import '@unocss/reset/tailwind.css'
import './globals.css'
import './base.css'

export default function Layout({ children }) {
  return <html lang="en"><body>{children}</body></html>
}

'use client'

import { useEffect, useState } from 'react'

// Read the rendered elements in the browser or native JS runtime. The server
// prints one JSON record per sample so the probe doesn't change the layout.
function sample(event) {
  const values = { event, width: window.innerWidth, height: window.innerHeight }
  for (const [tag, properties] of Object.entries({
    article: ['backgroundColor', 'color', 'flexDirection', 'paddingTop', 'borderTopLeftRadius'],
    h1: ['fontSize', 'color'],
    p: ['fontSize'],
    button: ['backgroundColor', 'color', 'height'],
    span: ['animationName', 'opacity'],
  })) {
    const element = document.querySelector(tag)
    const style = getComputedStyle(element)
    const { x, y, width, height } = element.getBoundingClientRect()
    values[tag] = { rect: [x, y, width, height] }
    for (const prop of properties) values[tag][prop] = style[prop]
  }
  fetch('/sample', { method: 'POST', body: JSON.stringify(values) })
}

export default function Card({ card, title, text, button, signal }) {
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    const timers = [250, 650, 1050, 1450].map(ms => setTimeout(() => sample(ms), ms))
    return () => timers.forEach(clearTimeout)
  }, [])
  return (
    <main>
      <article className={card}>
        <div>
          <span className={signal} />
          <h1 className={title}>Tide pools</h1>
          <p className={text}>Low tide at 8 am</p>
        </div>
        <button className={button} aria-pressed={saved}
          onPointerDown={() => setTimeout(() => sample('down'), 100)}
          onClick={() => setSaved(!saved)}>
          {saved ? 'Saved' : 'Save'}
        </button>
      </article>
    </main>
  )
}

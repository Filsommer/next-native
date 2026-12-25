# Long lists

Long lists work without a special component. Once a list hits 64 rows, the app turns on virtualization automatically, keeping only nearby rows in memory and creating the rest as you scroll. On your website, it renders as a normal list.

To turn virtualization on for shorter lists, add `data-native-virtual-list="on"`:

```tsx
export default function Orders() {
  const orders = Array.from({ length: 40 }, (_, i) => i + 1)
  return (
    <ul data-native-virtual-list="on">
      {orders.map(id => (
        <li key={id} style={{ padding: 18 }}>Order {id}</li>
      ))}
    </ul>
  )
}
```

Put the attribute directly on the element holding the rows and give each row a stable `key`. Browsers ignore it, and `off` disables it if a library measures every row up front.

To pull a list down for fresh data, see [Pull to refresh](pull-to-refresh.md).

## Keep what people typed

Off-screen rows can unmount and rebuild as you scroll, so store input values in parent state by item ID rather than inside each row, or typed text will be lost.

## If a list is slow

Tap **NN → Highlight** to check whether virtualization is on (virtualized rows show a dashed orange outline). Grids and sticky rows can turn it off, and the terminal logs when that happens.

Virtualization only saves drawing cost. React still runs every row, so loading around 50 items at a time usually helps most.

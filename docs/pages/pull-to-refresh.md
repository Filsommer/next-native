# Pull to refresh

People on phones expect to drag a screen down to reload it. Wrap a page in `PullToRefresh` to add that gesture:

```tsx
import { PullToRefresh } from "@next-native/core/refresh"

export default async function Orders() {
  const orders = await getOrders()
  return (
    <PullToRefresh>
      <h1>Orders</h1>
      <ul>
        {orders.map(order => <li key={order.id}>{order.title}</li>)}
      </ul>
    </PullToRefresh>
  )
}
```

In the app, pulling down runs the page on the server again and shows the phone’s own spinner. On your website it renders a plain `<div>`, so browsers keep their normal behavior.

## Load data in a Client Component

When a Client Component fetches the data, pass a function to `onRefresh` so the spinner stays until its promise finishes:

```tsx
<PullToRefresh onRefresh={() => refetch()}>
```

Handle errors inside that function so people know when a refresh didn’t work.

## Change the spinner color

`tint` sets the spinner color, for example `tint="#2563eb"`.

## Lists that scroll on their own

If a list scrolls inside its own box under a fixed header, put `PullToRefresh` on that box instead:

```tsx
<PullToRefresh className="flex-1 overflow-y-auto">
```

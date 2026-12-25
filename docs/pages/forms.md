# Data and forms

Fetch data in Server Components and save it with Server Actions the same way you do on your website. Your web forms keep working as before, while in the app they automatically get native text fields and the phone’s keyboard.

Here’s a page that saves a nickname in a cookie:

```tsx
import { cookies } from "next/headers"
import { Suspense } from "react"

export default function Page() {
  return (
    <Suspense fallback={<p>Loading your name…</p>}>
      <NicknameForm />
    </Suspense>
  )
}

async function NicknameForm() {
  async function save(form: FormData) {
    "use server"
    const name = form.get("name")
    if (typeof name !== "string") return
    const jar = await cookies()
    jar.set("nickname", name.trim().slice(0, 40))
  }

  const value = (await cookies()).get("nickname")?.value
  return (
    <form action={save}>
      <p>Hello, {value || "friend"}</p>
      <input name="name" aria-label="Nickname" />
      <button type="submit">Save</button>
    </form>
  )
}
```

The app and the browser don’t share cookies, so signing in on your website won’t sign you in to the app.

## While data loads

Without a loading state, a link tap feels frozen until the server responds. You have two ways to show feedback right away:

- Add a `loading.tsx` beside a page for a full-page placeholder.
- Wrap a slow section in `<Suspense>` so the rest of the screen renders first, as above.

To disable a submit button while a form is sending, read `useFormStatus` in a component inside the form.

## Before you release

Because Server Actions run on your server, the released app needs its public address in `serverUrl` (see [Hosting](hosting.md)). Also remember that users don’t all update at once, so older app versions may submit forms to a newer deployment. [Over-the-air updates](updates.md#forms-from-older-versions) shows how to keep them working.

Validate input and check user permissions inside every action, the same as on your website.

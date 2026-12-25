# Camera, location and files

For location and files, use the same browser APIs as on your website, because in the app they open the phone’s own prompts and pickers. For photos, next-native adds a `Camera` module.

## Say why you need access

Both platforms ask for permission and show your reason. Add a message for each feature you use in `next-native.config.json` (your website ignores this), then rebuild the app:

```json
{
  "permissions": {
    "camera": "Photograph a receipt for this expense.",
    "location": "Find nearby stores."
  }
}
```

Without a matching entry, the request fails. Leave out features you don’t use, because store reviewers ask about them.

## Take a photo

```tsx
"use client"
import { Camera } from "@next-native/core/camera"
import { useState } from "react"

export default function Receipt() {
  const [message, setMessage] = useState("")
  async function capture() {
    try {
      const photo = await Camera.takePhoto({ maxSize: 1200 })
      if (!photo) return setMessage("No photo selected")
      const file = await fetch(photo.uri).then(r => r.blob())
      setMessage("Ready to upload " + file.size + " bytes")
    } catch {
      setMessage("Couldn’t open the camera")
    }
  }
  return (
    <>
      <button onClick={capture}>Add receipt</button>
      <p role="status">{message}</p>
    </>
  )
}
```

`maxSize` caps the longer edge in pixels to keep uploads small, and `takePhoto` returns nothing if someone cancels. Put the blob in a `FormData` object to upload it, and save it if needed because `photo.uri` is temporary.

Simulators have no camera, so they open the photo library instead.

## Get the location

Call `navigator.geolocation.getCurrentPosition` after a tap like “Find a store” rather than on page load, because people are more likely to agree when they know why. Offer a fallback, like a postcode field, if they decline.

Location works only while the app is open, not in the background.

## Choose a file

`<input type="file">` opens the phone’s picker, and you read the file in `onChange` from `event.currentTarget.files?.[0]`.

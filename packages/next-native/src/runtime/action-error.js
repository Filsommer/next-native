// Next navigation identifies this error by name for both island and server forms.
export function unrecognizedAction(id) {
  const e = new Error(`Server Action "${id}" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action`);
  e.name = "UnrecognizedActionError";
  return e;
}

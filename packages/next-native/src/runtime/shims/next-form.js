// next/form for islands: Next's Form (client/app-dir/form.js) on the native router. A string `action` submits as a
// soft navigation, router.push / replace of the action URL with the form's fields as its query (`scroll`, `replace`);
// a function action is React's form action. Next's own Form bailed out natively (no app router context: `if
// (!router) return`), so the form's native GET ran (a new document on iOS). `prefetch` and `$nnLink` let the native
// shell prefetch the action's route when the form comes into view, as Next's Form does (`prefetch={false}`: none).
import { createElement } from "react";
import { runtime } from "../forms.js";
import { withBasePath, withoutBasePath } from "../route.js";
import { useRouter } from "./next-navigation.js";

const DISALLOWED = ["method", "encType", "target"];

export default function Form({ replace, scroll, prefetch, ref, ...props }) {
  const router = useRouter();
  for (const key of DISALLOWED) delete props[key]; // (as Next's: a navigating Form is always a GET of its own window)
  if (typeof props.action !== "string") return createElement("form", { ...props, ref });
  const action = withBasePath(props.action);
  const onSubmit = (event) => {
    if (typeof props.onSubmit === "function") {
      props.onSubmit(event);
      if (event.defaultPrevented) return;
    }
    let submitter = event.nativeEvent && event.nativeEvent.submitter;
    if (typeof submitter === "number" || submitter == null) submitter = runtime.host && runtime.host.instances.get(submitter ?? event.submitter) || null;
    let target = action;
    if (submitter) {
      const p = submitter.props || {};
      // Next leaves these to the browser: another enctype / method / target, a `javascript:` formAction
      if ((p.formEncType != null && p.formEncType !== "application/x-www-form-urlencoded") || (p.formMethod != null && p.formMethod !== "get")
        || (p.formTarget != null && p.formTarget !== "_self") || (typeof p.formAction === "string" && /\s*javascript:/i.test(p.formAction))) return;
      if (typeof p.formAction === "string") target = p.formAction;
      else if (typeof p.formAction === "function") return;
    }
    const url = new URL(target, globalThis.location.href);
    if (url.searchParams.size) url.search = ""; // (Next: the action's own query is dropped, the fields make the new one)
    for (const [name, value] of new FormData(event.currentTarget, submitter || undefined)) url.searchParams.append(name, typeof value === "string" ? value : value.name);
    event.preventDefault();
    const href = url.origin === globalThis.location.origin ? withoutBasePath(url.pathname) + url.search + url.hash : url.href;
    router[replace ? "replace" : "push"](href, { scroll });
  };
  return createElement("form", { ...props, ref, action, onSubmit, prefetch: prefetch === false ? false : null, $nnLink: true });
}

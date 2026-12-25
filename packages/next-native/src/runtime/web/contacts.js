// navigator.contacts (the Contact Picker API) as Chrome 157 on Android runs it: the
// system's contact picker, only the picked contacts' requested fields come back; no permission over the address book.
//   * select(properties, {multiple}): a tap (or key press) in the last 5 s required (SecurityError; not consumed, as
//     Chrome), at least one property (TypeError), one picker at a time (InvalidStateError), properties ⊆ getProperties()
//     (address / icon: a TypeError in Chrome's words for them when off; Chrome on Android 157 has them); cancel resolves []. Each ContactInfo has
//     the requested keys only, each an array (["Anna Haro"], [] when the contact has no email).
//   * getProperties() → ["email", "name", "tel"] (Chrome's order; Chrome on Android adds "address", "icon").
// Native (__nnWeb.contacts(properties "name,email,tel", multiple, callbackId)): resolves a JSON array of
// {name: [..], email: [..], tel: [..]} (cancel "[]"), or rejects with a DOMException name. iOS
// JS/Web/iOS/NNContactPicker.swift (CNContactPickerViewController), Android js/NNContactPicker.kt (ACTION_PICK).
import { DOMException } from "./events.js";
import { nativeAsync } from "./window.js";
import { userActivation } from "../dom-element.js";

const g = globalThis;
const KEY = Symbol("internal");
const SUPPORTED = ["email", "name", "tel"];
const ALL = ["address", "email", "icon", "name", "tel"]; // the ContactProperty enum
const fail = (msg) => `Failed to execute 'select' on 'ContactsManager': ${msg}`;
let showing = false;

export class ContactsManager {
  constructor(key) { if (key !== KEY) throw new TypeError("Failed to construct 'ContactsManager': Illegal constructor"); }
  getProperties() { return Promise.resolve(SUPPORTED.slice()); }
  select(properties, options) {
    try {
      if (arguments.length === 0) throw new TypeError(fail("1 argument required, but only 0 present."));
      if (properties === null || typeof properties !== "object" || typeof properties[Symbol.iterator] !== "function")
        throw new TypeError(fail("The provided value cannot be converted to a sequence."));
      const props = Array.from(properties, String);
      const bad = props.find((p) => !ALL.includes(p));
      if (bad !== undefined) throw new TypeError(fail(`The provided value '${bad}' is not a valid enum value of type ContactProperty.`));
      const multiple = options == null ? false : !!options.multiple;
      if (!(g.performance.now() - userActivation.at <= 5000))
        throw new DOMException(fail("A user gesture is required to call this method"), "SecurityError");
      if (!props.length) throw new TypeError(fail("At least one property must be provided"));
      if (showing) throw new DOMException(fail("Contacts Picker is already in use."), "InvalidStateError");
      const off = props.find((p) => !SUPPORTED.includes(p));
      if (off) throw new TypeError(fail(`The provided value '${off}' is not a valid enum value of type ContactProperty`));
      showing = true;
      const wanted = SUPPORTED.filter((p) => props.includes(p));
      return nativeAsync((id) => g.__nnWeb.contacts(wanted.join(","), multiple, id)).then(
        (json) => {
          showing = false;
          return JSON.parse(json).map((c) => Object.fromEntries(wanted.map((p) => [p, Array.isArray(c[p]) ? c[p].map(String) : []])));
        },
        () => { showing = false; throw new TypeError("Unable to open a contact selector"); });
    } catch (e) {
      return Promise.reject(e);
    }
  }
  get [Symbol.toStringTag]() { return "ContactsManager"; }
}

let manager = null;
export const contacts = () => (manager ??= new ContactsManager(KEY));

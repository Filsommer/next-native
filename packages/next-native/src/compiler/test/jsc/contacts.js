// navigator.contacts (src/runtime/web/contacts.js) over a fake picker (`__fakeContacts`, the harness's
// __nnWeb.contacts). Expected values: the Contact Picker spec and Chrome 157 on Android (contacts_manager.cc, the
// probe): check order, messages, the result's shape. A tap on the counter fixture
// gives the user activation.
var check = nn.check;
var same = function (a, b, what) { check(JSON.stringify(a) === JSON.stringify(b), what + ": " + JSON.stringify(a)); };
var P = { calls: [], pending: [] };
globalThis.__fakeContacts = function (props, multiple, id) { P.calls.push(props + (multiple ? " multiple" : "")); P.pending.push(id); };
var answer = function (error, value) { __nnWebResolve(P.pending.shift(), error, value); };
var S = {};
var settle = function (tag, p) { p.then(function (v) { S[tag] = { ok: v }; }, function (e) { S[tag] = { err: e.name + ": " + e.message, type: e.constructor.name }; }); };
var F = "Failed to execute 'select' on 'ContactsManager': ";

globalThis.__scenario = [
  {
    name: "contacts: the API's shape, getProperties, no user activation",
    run() {
      check("contacts" in navigator && "ContactsManager" in window, "feature test: 'contacts' in navigator && 'ContactsManager' in window");
      check(navigator.contacts === navigator.contacts && navigator.contacts instanceof ContactsManager, "[SameObject], a ContactsManager");
      same(Object.prototype.toString.call(navigator.contacts), "[object ContactsManager]", "toString tag");
      var thrown = "none";
      try { new ContactsManager(); } catch (e) { thrown = e.name + ": " + e.message; }
      same(thrown, "TypeError: Failed to construct 'ContactsManager': Illegal constructor", "no constructor");
      settle("props", navigator.contacts.getProperties());
      settle("noActivation", navigator.contacts.select(["name"]));
      settle("badEnumFirst", navigator.contacts.select(["phone"])); // WebIDL conversion comes before the activation check
    },
  },
  {
    name: "contacts: results of the first step; then a tap and Chrome's argument errors",
    run() {
      same(S.props, { ok: ["email", "name", "tel"] }, "getProperties (Chrome's order)");
      same(S.noActivation.err, "SecurityError: " + F + "A user gesture is required to call this method", "no tap: SecurityError");
      same(S.badEnumFirst.err, "TypeError: " + F + "The provided value 'phone' is not a valid enum value of type ContactProperty.", "unknown property");
      same(P.calls, [], "no picker without a tap");
      __nnMountIsland(-1, "[project]/app/counter.tsx [app-client] (ecmascript)", "default", JSON.stringify({ label: "Taps" }));
      nn.tap(nn.byText(-1, "Taps"));
      settle("empty", navigator.contacts.select([]));
      settle("address", navigator.contacts.select(["name", "address"]));
      settle("icon", navigator.contacts.select(["icon"]));
      settle("noArgs", navigator.contacts.select());
      settle("notSeq", navigator.contacts.select("name"));
      settle("first", navigator.contacts.select(["tel", "name", "tel"], { multiple: true }));
      settle("second", navigator.contacts.select(["email"]));
    },
  },
  {
    name: "contacts: one picker at a time; the picked contacts' requested keys only",
    run() {
      same(S.empty.err, "TypeError: " + F + "At least one property must be provided", "no property");
      same(S.address.err, "TypeError: " + F + "The provided value 'address' is not a valid enum value of type ContactProperty", "address: not supported here (Chrome's message when off; Chrome on Android has it)");
      same(S.icon.err, "TypeError: " + F + "The provided value 'icon' is not a valid enum value of type ContactProperty", "icon");
      same(S.noArgs.type + " " + S.notSeq.type, "TypeError TypeError", "no argument / not a sequence");
      same(P.calls, ["name,tel multiple"], "one native call, the properties once each in a fixed order, multiple");
      same(S.second.err, "InvalidStateError: " + F + "Contacts Picker is already in use.", "a second call while it shows");
      check(S.first === undefined, "the first waits for the picker");
      answer(null, JSON.stringify([{ name: ["Anna Haro"], tel: ["555-522-8243"] }, { name: ["Kate Bell"], tel: ["(555) 564-8583", "(415) 555-3695"], email: ["kate@mac.com"] }, { tel: [] }]));
    },
  },
  {
    name: "contacts: the result; cancel; a picker that cannot open",
    run() {
      same(S.first, { ok: [{ name: ["Anna Haro"], tel: ["555-522-8243"] }, { name: ["Kate Bell"], tel: ["(555) 564-8583", "(415) 555-3695"] }, { name: [], tel: [] }] },
        "arrays per requested property, other keys left out, [] for a missing field");
      settle("cancel", navigator.contacts.select(["email"]));
      answer(null, "[]");
    },
  },
  {
    name: "contacts: cancel resolves []",
    run() {
      same(S.cancel, { ok: [] }, "cancel");
      settle("failed", navigator.contacts.select(["name"]));
      answer("InvalidStateError", "Unable to open a contact selector");
    },
  },
  {
    name: "contacts: failure is Chrome's TypeError, and the picker can open again",
    run() {
      same(S.failed.err, "TypeError: Unable to open a contact selector", "failure");
      settle("again", navigator.contacts.select(["email"]));
      same(P.calls.slice(-1), ["email"], "a new call reaches the picker");
      answer(null, "[]");
    },
  },
];

"use strict";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December"];
const OCCASIONS = ["Christmas", "Birthday", "Anniversary", "Just because"];
const STATUS = { idea: "Idea", bought: "Bought", wrapped: "Wrapped", given: "Given" };
const ABOUT = ["Kids", "Partner", "Pets", "Clothing sizes", "Address", "Favorites"];
const KINDS = { birthday: "Birthday", anniversary: "Anniversary", other: "Something else" };

let S = null;

// ---------- appearance ----------

// Dark unless this device was set to something else on the People page.
const systemDark = matchMedia("(prefers-color-scheme: dark)");
function theme() {
  try { return localStorage.getItem("theme") || "dark"; } catch { return "dark"; }
}
function applyTheme(choice = theme()) {
  const dark = choice === "dark" || (choice === "auto" && systemDark.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector("meta[name=theme-color]").content = dark ? "#14213d" : "#d9e6f2";
}
applyTheme();
systemDark.addEventListener("change", () => applyTheme());

const view = { occasion: "Christmas", year: new Date().getFullYear() };

// ---------- helpers ----------

// Builds elements with text nodes only, so nothing people type is run as HTML.
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  return el;
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({ error: `The server answered with an error (${res.status}).` }));
  if (!res.ok) {
    if (res.status === 401) codeScreen("", data.digits);
    throw Object.assign(new Error(data.error), { status: res.status });
  }
  return data;
}

const money = (c) => (c / 100).toLocaleString("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: c % 100 ? 2 : 0,
});
const person = (id) => S.people.find((p) => p.id === id);
const byName = (a, b) => a.name.localeCompare(b.name);
const joinNames = (names) => names.length < 3 ? names.join(" and ")
  : names.slice(0, -1).join(", ") + " and " + names.at(-1);
const possessive = (n) => n + (/s$/i.test(n) ? "’" : "’s");
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const sameOccasion = (a, b) => a.toLowerCase() === b.toLowerCase();

function toast(message) {
  document.querySelector(".toast")?.remove();
  const el = h("div", { class: "toast", role: "status" }, message);
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}

function today() {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
}

// Feb 29 dates fall on Feb 28 in ordinary years.
function occurrence(d, year) {
  const last = new Date(year, d.month, 0).getDate();
  return new Date(year, d.month - 1, Math.min(d.day, last));
}

function next(d) {
  const t = today();
  let when = occurrence(d, d.yearly ? t.getFullYear() : d.year);
  if (when < t && d.yearly) when = occurrence(d, t.getFullYear() + 1);
  if (d.yearly && d.year && when.getFullYear() < d.year) when = occurrence(d, d.year);
  return { d, when, days: Math.round((when - t) / 864e5) };
}

const upcoming = (list) => list.map(next).filter((n) => n.days >= 0)
  .sort((a, b) => a.when - b.when);

function away(days) {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days < 60) return `in ${days} days`;
  return `in ${Math.round(days / 30.4)} months`;
}

function who(d) {
  return joinNames(d.people.map(person).filter(Boolean).sort(byName).map((p) => p.name));
}

function dateTitle(d) {
  if (d.kind === "birthday") return `${possessive(who(d))} birthday`;
  if (d.kind === "anniversary") return d.title || `${possessive(who(d))} anniversary`;
  return d.title;
}

function milestone(n) {
  const years = n.d.year && n.d.yearly ? n.when.getFullYear() - n.d.year : 0;
  if (years <= 0) return "";
  return n.d.kind === "birthday" ? `turns ${years}` : plural(years, "year");
}

// ---------- entry ----------

let digitsOnly = true;
function codeScreen(shown, digits = digitsOnly) {
  digitsOnly = digits;
  S = null;
  document.querySelectorAll("dialog").forEach((d) => d.remove());
  const error = h("p", { class: "error", role: "alert" }, shown || "");
  const input = h("input", {
    id: "code", type: "password", inputmode: digits ? "numeric" : "text", autocomplete: "current-password",
    required: true, "aria-label": "Code",
  });
  const form = h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = "";
      try {
        await api("POST", "/api/enter", { code: input.value });
        await load();
      } catch (err) {
        error.textContent = err.message;
        input.select();
      }
    },
  }, h("h1", null, "Kith & Kin"), h("label", { for: "code" }, "Enter the code to come in"),
  input, error, h("button", { class: "primary" }, "Open"));
  document.body.className = "gate";
  document.body.replaceChildren(form);
  input.focus();
}

async function load() {
  S = await api("GET", "/api/state");
  render();
}

async function change(method, path, body, done) {
  const result = await api(method, path, body);
  await load();
  if (done) toast(done);
  return result;
}

const attempt = (fn) => async () => {
  try { await fn(); } catch (e) { toast(e.message); }
};

// ---------- shell ----------

function render() {
  if (!S) return;
  const [route, arg] = location.hash.replace(/^#\/?/, "").split("/");
  const p = route === "person" && person(Number(arg));
  const page = p ? personPage(p) : route === "gifts" ? giftsPage()
    : route === "people" || route === "person" ? peoplePage() : datesPage();
  const here = p || route === "person" ? "people" : ["gifts", "people"].includes(route) ? route : "dates";
  const y = window.scrollY;
  document.body.className = "";
  document.body.replaceChildren(
    h("header", { class: "top" },
      h("a", { class: "brand", href: "#/dates" }, "Kith & Kin"),
      h("nav", { "aria-label": "Main" }, [["dates", "Dates"], ["gifts", "Gifts"], ["people", "People"]]
        .map(([id, label]) => h("a", { href: `#/${id}`, "aria-current": here === id && "page" }, label)))),
    h("main", null, page),
    ...document.querySelectorAll("dialog, .toast"));
  window.scrollTo(0, y);
}

const empty = (message, label, action) => h("div", { class: "empty" },
  h("p", null, message), h("button", { class: "primary", onclick: action }, label));

// ---------- dates ----------

function datesPage() {
  if (!S.people.length) {
    return empty("Add someone and their birthday to start the calendar.", "Add a person", () => personForm());
  }
  const list = upcoming(S.dates);
  if (!list.length) {
    return empty("No dates coming up yet. Add a birthday or anniversary.", "Add a date", () => dateForm());
  }
  const first = list[0];
  const same = list.filter((n) => n.days === first.days);
  const start = today().getMonth();
  const months = MONTHS.map((_, i) => (start + i) % 12);
  // Yearly dates earlier this month sit in this month too, after they pass.
  const inMonth = (m) => list.filter((n) => n.when.getMonth() === m)
    .sort((a, b) => a.when.getDate() - b.when.getDate());

  return [
    h("section", { class: "next" },
      h("p", { class: "next-when" }, away(first.days)[0].toUpperCase() + away(first.days).slice(1)),
      same.map((n) => h("h1", null, h("button", { class: "plain", onclick: () => dateForm(n.d) },
        dateTitle(n.d)))),
      h("p", null, first.when.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }),
        same.length === 1 && milestone(first) ? `, ${n1(first)}` : "")),
    h("div", { class: "bar" }, h("h2", null, "Calendar"),
      h("button", { class: "primary", onclick: () => dateForm() }, "Add a date")),
    h("div", { class: "months" }, months.map((m) => {
      const items = inMonth(m);
      return h("section", { class: items.length ? "month" : "month blank" },
        h("h3", null, MONTHS[m]),
        items.length ? h("ol", null, items.map((n) => h("li", null,
          h("button", { class: "plain day", onclick: () => dateForm(n.d) },
            h("span", { class: "num" }, String(n.when.getDate())),
            h("span", { class: `what ${n.d.kind}` },
              h("b", null, n.d.kind === "birthday" ? who(n.d) : dateTitle(n.d)),
              h("small", null, [
                { birthday: "Birthday", anniversary: "Anniversary", other: who(n.d) }[n.d.kind],
                milestone(n), n.days < 60 ? away(n.days)
                  : n.d.yearly ? "" : String(n.when.getFullYear()),
              ].filter(Boolean).join(", "))))))) : h("p", { class: "quiet" }, "Nothing yet"));
    })),
  ];
}

function n1(n) {
  const m = milestone(n);
  return n.d.kind === "birthday" ? m.replace("turns", "turning") : m;
}

// ---------- gifts ----------

function giftsPage() {
  if (!S.people.length) {
    return empty("Add someone first, then track what you give each other.", "Add a person", () => personForm());
  }
  const names = [...OCCASIONS];
  for (const g of S.gifts) if (!names.some((o) => sameOccasion(o, g.occasion))) names.push(g.occasion);
  const shown = S.gifts.filter((g) => g.year === view.year && sameOccasion(g.occasion, view.occasion));
  const mine = shown.filter((g) => g.direction === "given");
  const ready = mine.filter((g) => g.status !== "idea");
  const spent = ready.reduce((n, g) => n + (g.price || 0), 0);
  const covered = new Set(ready.map((g) => g.person_id));
  const thanks = shown.filter((g) => g.direction === "received" && !g.thanked).length;
  const facts = [
    `${covered.size} of ${plural(S.people.length, "person").replace("persons", "people")} covered`,
    `${money(spent)} spent`,
    thanks && `${plural(thanks, "thank-you")} to send`,
  ].filter(Boolean);
  const step = (by) => () => { view.year += by; render(); };

  return [
    h("div", { class: "season" },
      h("label", { class: "sr", for: "occasion" }, "Occasion"),
      h("select", { id: "occasion", onchange: (e) => { view.occasion = e.target.value; render(); } },
        names.map((o) => h("option", { selected: sameOccasion(o, view.occasion) }, o))),
      h("div", { class: "year" },
        h("button", { onclick: step(-1), "aria-label": "Previous year" }, "‹"),
        h("span", { "aria-live": "polite" }, String(view.year)),
        h("button", { onclick: step(1), "aria-label": "Next year" }, "›"))),
    h("p", { class: "facts" }, facts.map((f) => h("span", null, f))),
    h("div", { class: "exchange" },
      h("div", { class: "exchange-head", "aria-hidden": "true" },
        h("span", null, ""), h("span", null, "From me"), h("span", null, "To me")),
      [...S.people].sort(byName).map((p) => {
        const open = openWishes(p).length;
        const col = (direction, label) => {
          const gifts = shown.filter((g) => g.person_id === p.id && g.direction === direction);
          return h("div", { class: `side ${direction}` },
            h("h4", null, label), gifts.map((g) => giftRow(g)),
            h("button", {
              class: "add", "aria-label": `Add a gift ${direction === "given" ? "for" : "from"} ${p.name}`,
              onclick: () => giftForm({ person_id: p.id, direction, occasion: view.occasion, year: view.year }),
            }, "Add gift"));
        };
        return h("section", { class: "swap" },
          h("h3", null, h("a", { href: `#/person/${p.id}` }, p.name),
            open > 0 && h("small", null, `${plural(open, "idea")} on their list`)),
          col("given", "From me"), col("received", "To me"));
      })),
  ];
}

function giftRow(g, context) {
  const update = (patch) => attempt(() => change("PUT", `/api/gifts/${g.id}`, { ...g, ...patch }));
  return h("div", { class: "gift" },
    h("button", { class: "plain gift-name", onclick: () => giftForm(g) }, g.title,
      (g.price != null || context) && h("small", null,
        [context, g.price != null && money(g.price)].filter(Boolean).join(", "))),
    g.direction === "given"
      ? h("select", {
        class: `status ${g.status}`, "aria-label": `Status of ${g.title}`,
        onchange: (e) => update({ status: e.target.value })(),
      }, Object.entries(STATUS).map(([k, v]) => h("option", { value: k, selected: k === g.status }, v)))
      : h("label", { class: "thanks" }, h("input", {
        type: "checkbox", checked: !!g.thanked, onchange: (e) => update({ thanked: e.target.checked })(),
      }), "Thanked"));
}

// ---------- people ----------

const claim = (w) => S.gifts.find((g) => g.wish_id === w.id);
const openWishes = (p) => S.wishes.filter((w) => w.person_id === p.id && !claim(w));

function peoplePage() {
  if (!S.people.length) {
    return empty("Nobody here yet. Add the first person.", "Add a person", () => personForm());
  }
  return [
    h("div", { class: "bar" }, h("h1", null, "People"),
      h("button", { class: "primary", onclick: () => personForm() }, "Add a person")),
    h("div", { class: "circles" }, [["family", "Family"], ["friends", "Friends"]].map(([id, label]) => {
      const list = S.people.filter((p) => p.circle === id).sort(byName);
      return list.length > 0 && h("section", null, h("h2", null, label),
        h("ul", { class: "people" }, list.map((p) => {
          const soon = upcoming(S.dates.filter((d) => d.people.includes(p.id)))[0];
          return h("li", null, h("a", { href: `#/person/${p.id}` },
            h("b", null, p.name), h("span", null, p.relation),
            h("small", null, soon ? `${soon.d.kind === "birthday" ? "Birthday" : dateTitle(soon.d)} ${away(soon.days)}` : "No dates yet")));
        })));
    })),
    h("footer", null,
      S.default_code && h("p", null, "This is still using the default code, 4321. Change ACCESS_CODE before opening it to the internet."),
      h("label", { class: "theme" }, "Appearance",
        h("select", {
          onchange: (e) => {
            try { localStorage.setItem("theme", e.target.value); } catch { /* applies until reload */ }
            applyTheme(e.target.value);
          },
        }, [["dark", "Dark"], ["light", "Light"], ["auto", "Match device"]]
          .map(([v, label]) => h("option", { value: v, selected: v === theme() }, label)))),
      h("a", { href: "/api/backup", download: true }, "Download a backup"),
      h("button", { class: "link", onclick: attempt(async () => { await api("POST", "/api/leave", {}); codeScreen(); }) }, "Lock this device")),
  ];
}

function personPage(p) {
  const dates = S.dates.filter((d) => d.people.includes(p.id)).map(next).sort((a, b) =>
    (a.days < 0) - (b.days < 0) || a.when - b.when);
  const wishes = S.wishes.filter((w) => w.person_id === p.id);
  const gifts = S.gifts.filter((g) => g.person_id === p.id).sort((a, b) => b.year - a.year || b.id - a.id);
  const history = (direction, title) => {
    const list = gifts.filter((g) => g.direction === direction);
    return h("section", null, h("div", { class: "bar" }, h("h2", null, title),
      h("button", { onclick: () => giftForm({ person_id: p.id, direction }) }, "Add gift")),
    list.length ? list.map((g) => giftRow(g, `${g.occasion} ${g.year}`))
      : h("p", { class: "quiet" }, "Nothing recorded yet."));
  };
  return [
    h("div", { class: "bar person-head" },
      h("div", null, h("h1", null, p.name), p.relation && h("p", null, p.relation)),
      h("button", { onclick: () => personForm(p) }, "Edit")),
    p.notes && h("p", { class: "notes" }, p.notes),
    h("div", { class: "panels" },
      aboutPanel(p),
      h("section", null, h("div", { class: "bar" }, h("h2", null, "Dates"),
        h("button", { onclick: () => dateForm({ people: [p.id], kind: "birthday", yearly: 1 }) }, "Add date")),
      dates.length ? h("ol", { class: "dates" }, dates.map((n) => h("li", null,
        h("button", { class: "plain day", onclick: () => dateForm(n.d) },
          h("span", { class: "num" }, String(n.d.day)),
          h("span", { class: `what ${n.d.kind}` },
            h("b", null, n.d.kind === "birthday" ? "Birthday" : dateTitle(n.d)),
            h("small", null, [MONTHS[n.d.month - 1] + (n.d.year ? ` ${n.d.year}` : ""),
              milestone(n), n.days >= 0 && away(n.days)].filter(Boolean).join(", ")))))))
        : h("p", { class: "quiet" }, "No dates yet.")),
      h("section", null, h("div", { class: "bar" }, h("h2", null, "Wish list"),
        h("button", { onclick: () => wishForm(p) }, "Add wish")),
      wishes.length ? wishes.map((w) => {
        const g = claim(w);
        return h("div", { class: "gift" },
          h("div", { class: "gift-name" },
            h("button", { class: "plain", onclick: () => wishForm(p, w) }, w.title),
            h("small", null, [w.price != null && money(w.price), w.notes].filter(Boolean).join(", ")),
            w.url && h("a", { class: "out", href: w.url, target: "_blank", rel: "noopener noreferrer" }, "Open link")),
          g ? h("button", { class: "claimed", onclick: () => giftForm(g) }, `${STATUS[g.status]}, ${g.year}`)
            : h("button", {
              onclick: () => giftForm({
                person_id: p.id, direction: "given", title: w.title, price: w.price,
                url: w.url, wish_id: w.id,
              }),
            }, "Get this"));
      }) : h("p", { class: "quiet" }, "Nothing on the list yet."), sharing(p)),
      history("given", `From me to ${p.name}`), history("received", `From ${p.name} to me`)),
  ];
}

// Labels already used for anyone, then the starter ones, without repeats.
function aboutLabels() {
  const labels = [];
  for (const l of [...S.details.map((d) => d.label), ...ABOUT]) {
    if (!labels.some((x) => x.toLowerCase() === l.toLowerCase())) labels.push(l);
  }
  return labels;
}

function aboutPanel(p) {
  const mine = S.details.filter((d) => d.person_id === p.id);
  const unused = aboutLabels()
    .filter((l) => !mine.some((d) => d.label.toLowerCase() === l.toLowerCase())).slice(0, 6);
  return h("section", null,
    h("div", { class: "bar" }, h("h2", null, "About"),
      h("button", { onclick: () => detailForm(p) }, "Add field")),
    mine.map((d) => h("button", { class: "plain detail", onclick: () => detailForm(p, d) },
      h("small", null, d.label), h("span", null, d.value))),
    unused.length > 0 && h("div", { class: "suggest" },
      h("small", null, "Quick add"),
      unused.map((l) => h("button", { onclick: () => detailForm(p, { label: l }) }, l))));
}

function detailForm(p, d) {
  const value = area("value", d?.value);
  value.required = true;
  value.maxLength = 2000;
  value.autofocus = !!d?.label && !d.id;
  dialog(d?.id ? `Edit ${d.label}` : `About ${p.name}`, [
    field("Field name", input("label", d?.label, {
      required: true, maxlength: 60, list: "labels", autofocus: !d, autocapitalize: "sentences",
      placeholder: "Kids, shoe size, favorite coffee",
    })),
    h("datalist", { id: "labels" }, aboutLabels().map((l) => h("option", { value: l }))),
    field("Details", value, "Use a new line for each one if there are several"),
  ], (v) => change(d?.id ? "PUT" : "POST", d?.id ? `/api/details/${d.id}` : "/api/details",
    { person_id: p.id, label: v.label, value: v.value }, `${v.label.trim()} saved`),
  d?.id && {
    ask: `Delete ${d.label} from ${p.name}?`,
    go: () => change("DELETE", `/api/details/${d.id}`, null, `${d.label} deleted`),
  });
}

function sharing(p) {
  if (!p.share_token) {
    return h("div", { class: "share" },
      h("p", null, `Let ${p.name} add to this list with a private link. They see only their own list, never your gifts.`),
      h("button", { onclick: attempt(() => change("POST", `/api/people/${p.id}/share`, {}, "Link created")) }, "Create link"));
  }
  const input = h("input", {
    readonly: true, value: `${location.origin}/list/${p.share_token}`,
    "aria-label": `${possessive(p.name)} list link`, onfocus: (e) => e.target.select(),
  });
  return h("div", { class: "share" },
    h("p", null, `Send this link to ${p.name}. It opens their list without the code.`), input,
    h("div", { class: "row" },
      h("button", {
        onclick: async () => {
          // Clipboard access needs HTTPS; select the text for copying by hand otherwise.
          try { await navigator.clipboard.writeText(input.value); toast("Link copied"); }
          catch { input.focus(); input.select(); toast(document.execCommand("copy") ? "Link copied" : "Copy the selected link"); }
        },
      }, "Copy link"),
      h("button", {
        class: "link", onclick: attempt(async () => {
          if (confirm(`Turn off ${possessive(p.name)} link? It will stop working.`)) {
            await change("DELETE", `/api/people/${p.id}/share`, null, "Link turned off");
          }
        }),
      }, "Turn off link")));
}

// ---------- forms ----------

let fieldId = 0;
function field(label, control, hint) {
  control.id = `f${++fieldId}`;
  return h("div", { class: "field" }, h("label", { for: control.id }, label), control,
    hint && h("small", null, hint));
}
const input = (name, value, props) => h("input", { name, value: value ?? "", autocomplete: "off", ...props });
const area = (name, value) => h("textarea", { name, rows: 3, value: value ?? "" });
const picker = (name, options, value, props) => h("select", { name, ...props },
  options.map(([v, label]) => h("option", { value: v, selected: String(v) === String(value) }, label)));
const priceInput = (cents) => input("price", cents == null ? "" : (cents / 100).toFixed(2).replace(/\.00$/, ""),
  { inputmode: "decimal", placeholder: "Optional" });

function toCents(s) {
  const v = s.replace(/[$,\s]/g, "");
  if (!v) return null;
  if (!/^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(v)) throw new Error("Enter the price as a number, like 24.99");
  return Math.round(Number(v) * 100);
}
function toYear(s) {
  if (!s.trim()) return null;
  if (!/^\d{4}$/.test(s.trim())) throw new Error("Enter the year with four digits, or leave it empty");
  return Number(s);
}

// Shared dialog: `save` gets the form values and returns the toast text.
function dialog(title, fields, save, remove) {
  const error = h("p", { class: "error", role: "alert" });
  const submit = h("button", { class: "primary" }, "Save");
  const run = async (fn) => {
    submit.disabled = true;
    error.textContent = "";
    try {
      await fn();
      box.close();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      submit.disabled = false;
    }
  };
  const form = h("form", {
    onsubmit: (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      run(() => save(Object.fromEntries(fd), fd));
    },
  }, h("div", { class: "sheet-bar" },
    h("button", { type: "button", onclick: () => box.close() }, "Cancel"),
    h("h2", null, title), submit, error),
  fields, remove && h("button", {
    type: "button", class: "link danger",
    onclick: () => confirm(remove.ask) && run(remove.go),
  }, "Delete"));
  const box = h("dialog", { "aria-label": title, onclose: () => box.remove() }, form);
  document.body.append(box);
  box.showModal();
  return form;
}

const dateFields = (d, label) => h("fieldset", { class: "when" }, h("legend", null, label),
  picker("month", [["", "Month"], ...MONTHS.map((m, i) => [i + 1, m])], d.month ?? "", { "aria-label": "Month" }),
  input("day", d.day, { type: "number", inputmode: "numeric", min: 1, max: 31, placeholder: "Day", "aria-label": "Day" }),
  input("year", d.year, { inputmode: "numeric", placeholder: "Year", "aria-label": "Year, optional", maxlength: 4 }));

function personForm(p) {
  dialog(p ? `Edit ${p.name}` : "Add a person", [
    field("Name", input("name", p?.name, { required: true, maxlength: 100, autofocus: !p, autocapitalize: "words" })),
    field("Group", picker("circle", [["family", "Family"], ["friends", "Friends"]], p?.circle)),
    field("Relationship", input("relation", p?.relation, { maxlength: 100, placeholder: "Sister, neighbor, college friend" })),
    !p && dateFields({}, "Birthday (optional, year too)"),
    field("Notes", area("notes", p?.notes), "Sizes, favorites, allergies"),
  ], async (v) => {
    const body = { name: v.name, circle: v.circle, relation: v.relation, notes: v.notes };
    if (p) return change("PUT", `/api/people/${p.id}`, body, "Saved");
    let birthday = null;
    if (v.month || v.day || v.year) {
      if (!v.month || !v.day) throw new Error("Enter both the month and day of the birthday, or leave it empty");
      const y = toYear(v.year);
      const check = new Date(y || 2000, v.month - 1, v.day);
      if (check.getMonth() !== v.month - 1) throw new Error("That day isn't in that month");
      birthday = { kind: "birthday", month: Number(v.month), day: Number(v.day), year: y };
    }
    const { id } = await api("POST", "/api/people", body);
    if (birthday) {
      try { await api("POST", "/api/dates", { ...birthday, people: [id] }); }
      catch (e) { toast(`${v.name} was added, but not the birthday: ${e.message}`); await load(); return; }
    }
    await load();
    toast(`${v.name} added`);
  }, p && {
    ask: `Delete ${p.name}? Their details, dates, wish list and gift history go too.`,
    go: async () => { location.hash = "#/people"; await change("DELETE", `/api/people/${p.id}`, null, `${p.name} deleted`); },
  });
}

function dateForm(d) {
  if (!S.people.length) return personForm();
  const cur = d || { kind: "birthday", people: [], yearly: 1 };
  const title = field("Name", input("title", cur.title, { maxlength: 200 }));
  const yearly = h("label", { class: "check" },
    h("input", { type: "checkbox", name: "yearly", checked: !!cur.yearly }), "Repeats every year");
  const kind = picker("kind", Object.entries(KINDS), cur.kind);
  const sync = () => {
    title.hidden = kind.value === "birthday";
    title.querySelector("input").required = kind.value === "other";
    title.querySelector("input").placeholder = kind.value === "other" ? "Graduation, retirement, adoption day" : "Optional";
    yearly.hidden = kind.value !== "other";
  };
  kind.addEventListener("change", sync);
  dialog(cur.id ? "Edit date" : "Add a date", [
    field("Type", kind), title,
    h("fieldset", { class: "who" }, h("legend", null, "Who it's for"),
      [...S.people].sort(byName).map((p) => h("label", { class: "check" },
        h("input", { type: "checkbox", name: "people", value: p.id, checked: cur.people.includes(p.id) }), p.name))),
    dateFields(cur, "Date (year optional)"), yearly,
  ], async (v, fd) => {
    if (!v.month || !v.day) throw new Error("Enter the month and day");
    await change(cur.id ? "PUT" : "POST", cur.id ? `/api/dates/${cur.id}` : "/api/dates", {
      kind: v.kind, title: v.kind === "birthday" ? "" : v.title, month: Number(v.month),
      day: Number(v.day), year: toYear(v.year), yearly: !!v.yearly,
      people: fd.getAll("people").map(Number),
    }, "Date saved");
  }, cur.id && {
    ask: `Delete ${dateTitle(cur)}?`,
    go: () => change("DELETE", `/api/dates/${cur.id}`, null, "Date deleted"),
  });
  sync();
}

function giftForm(g) {
  const cur = { direction: "given", occasion: view.occasion, year: view.year, status: "idea", ...g };
  const status = field("Status", picker("status", Object.entries(STATUS), cur.status));
  const thanked = h("label", { class: "check" },
    h("input", { type: "checkbox", name: "thanked", checked: !!cur.thanked }), "I've said thank you");
  const direction = picker("direction", [["given", "I'm giving it"], ["received", "They gave it to me"]], cur.direction);
  const sync = () => {
    status.hidden = direction.value !== "given";
    thanked.hidden = direction.value === "given";
  };
  direction.addEventListener("change", sync);
  const occasions = [...new Set([...OCCASIONS, ...S.gifts.map((x) => x.occasion)])];
  dialog(cur.id ? "Edit gift" : cur.direction === "given" ? "Add a gift from me" : "Add a gift to me", [
    field("Gift", input("title", cur.title, { required: true, maxlength: 200, autofocus: !cur.id && !cur.title })),
    field("Person", picker("person_id", [...S.people].sort(byName).map((p) => [p.id, p.name]), cur.person_id)),
    field("Direction", direction),
    h("div", { class: "pair" },
      field("Occasion", input("occasion", cur.occasion, { required: true, maxlength: 60, list: "occasions" })),
      field("Year", input("year", cur.year, { required: true, inputmode: "numeric", maxlength: 4 }))),
    h("datalist", { id: "occasions" }, occasions.map((o) => h("option", { value: o }))),
    h("div", { class: "pair" }, field("Price", priceInput(cur.price)), status),
    thanked, field("Link", input("url", cur.url, { inputmode: "url", autocapitalize: "none", placeholder: "Optional", maxlength: 2000 })),
    cur.id && cur.url && h("a", { class: "out", href: cur.url, target: "_blank", rel: "noopener noreferrer" }, "Open link"),
    field("Notes", area("notes", cur.notes)),
  ], (v) => change(cur.id ? "PUT" : "POST", cur.id ? `/api/gifts/${cur.id}` : "/api/gifts", {
    title: v.title, person_id: Number(v.person_id), direction: v.direction, occasion: v.occasion,
    year: toYear(v.year), price: toCents(v.price), status: v.status, thanked: !!v.thanked,
    url: v.url, notes: v.notes, wish_id: cur.wish_id ?? null,
  }, "Gift saved"), cur.id && {
    ask: `Delete ${cur.title}?`,
    go: () => change("DELETE", `/api/gifts/${cur.id}`, null, "Gift deleted"),
  });
  sync();
}

const wishFields = (w) => [
  field("Item", input("title", w?.title, { required: true, maxlength: 200 })),
  field("Link", input("url", w?.url, { inputmode: "url", autocapitalize: "none", placeholder: "Optional", maxlength: 2000 })),
  field("Price", priceInput(w?.price)),
  field("Notes", input("notes", w?.notes, { placeholder: "Size, color, where to find it", maxlength: 1000 })),
];
const wishBody = (v) => ({ title: v.title, url: v.url, price: toCents(v.price), notes: v.notes });

function wishForm(p, w) {
  dialog(w ? "Edit wish" : `Add to ${possessive(p.name)} list`, wishFields(w),
    (v) => change(w ? "PUT" : "POST", w ? `/api/wishes/${w.id}` : "/api/wishes",
      { ...wishBody(v), person_id: p.id }, "Wish saved"),
    w && {
      ask: `Remove ${w.title} from the list?`,
      go: () => change("DELETE", `/api/wishes/${w.id}`, null, "Removed from the list"),
    });
}

// ---------- the page a person sees through their own link ----------

async function sharedPage(token) {
  const url = `/api/list/${token}`;
  const show = (data) => {
    const error = h("p", { class: "error", role: "alert" });
    const form = h("form", {
      class: "card", onsubmit: async (e) => {
        e.preventDefault();
        try {
          show(await api("POST", url, wishBody(Object.fromEntries(new FormData(form)))));
          toast("Added to your list");
        } catch (err) { error.textContent = err.message; }
      },
    }, h("h2", null, "Add something"), wishFields(), error, h("button", { class: "primary" }, "Add to my list"));
    document.title = `${possessive(data.name)} wish list`;
    document.body.className = "shared";
    document.body.replaceChildren(h("main", null, h("h1", null, `${possessive(data.name)} wish list`),
      data.wishes.length ? h("div", null, data.wishes.map((w) => h("div", { class: "gift" },
        h("div", { class: "gift-name" }, h("span", null, w.title),
          h("small", null, [w.price != null && money(w.price), w.notes].filter(Boolean).join(", ")),
          w.url && h("a", { class: "out", href: w.url, target: "_blank", rel: "noopener noreferrer" }, "Open link")),
        h("button", {
          "aria-label": `Remove ${w.title}`, onclick: attempt(async () => {
            if (confirm(`Remove ${w.title} from your list?`)) show(await api("DELETE", `${url}/${w.id}`));
          }),
        }, "Remove")))) : h("p", { class: "quiet" }, "Your list is empty. Add the first thing below."), form));
  };
  try { show(await api("GET", url)); } catch (e) {
    document.body.replaceChildren(h("main", null, h("h1", null, "Wish list"), h("p", null, e.message)));
  }
}

// ---------- start ----------

const shared = location.pathname.match(/^\/list\/([\w-]+)$/);
if (shared) sharedPage(shared[1]);
else {
  window.addEventListener("hashchange", () => {
    document.querySelectorAll("dialog").forEach((d) => d.close());
    render();
    window.scrollTo(0, 0);
  });
  // Pick up changes made on another device when coming back to the tab.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && S && !document.querySelector("dialog")) load().catch(() => {});
  });
  load().catch((e) => { if (e.status !== 401) codeScreen(e.message); });
}

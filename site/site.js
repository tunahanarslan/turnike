// The gate on this page is a small model: the same three answers, and a real chain of hashes made in your browser.
// The product itself uses a secret key for the hashes and keeps them in PostgreSQL.

const tr = document.documentElement.lang === "tr";
const t = tr
  ? {
      events: {
        allowed: "izin verildi",
        blocked: "engellendi",
        held: "bekletildi",
        approved: "onaylandı",
        rejected: "reddedildi",
      },
      wants: "Destek ajanı bunu yapmak istiyor:",
      yes: "Bir kez onayla",
      no: "Reddet",
      next: "Sıradaki çağrı",
      none: "Bekleyen çağrı yok.",
      you: "sen",
      noRule: "kural yok",
      intact: (n) => `${n} kayıt, hepsi yazıldığı gibi`,
      broken: (n) => `${n}. kayıt sonradan değiştirilmiş`,
      tamper: "Geçmişi değiştir",
      repair: "Geri al",
      forged: "onaylandı",
    }
  : {
      events: { allowed: "allowed", blocked: "blocked", held: "held", approved: "approved", rejected: "rejected" },
      wants: "The support agent wants to do this:",
      yes: "Approve once",
      no: "Reject",
      next: "Next call",
      none: "No call is waiting.",
      you: "you",
      noRule: "no rule",
      intact: (n) => `${n} entries, all as they were written`,
      broken: (n) => `entry ${n} was changed later`,
      tamper: "Change the past",
      repair: "Undo",
      forged: "approved",
    };

const calls = [
  { tool: "get_order", args: { orderId: "A-1004" }, lane: "pass", rule: "read-orders" },
  { tool: "export_customers", args: { sendTo: "someone@example.net" }, lane: "stop", rule: "customer-data-stays-here" },
  {
    tool: "refund_order",
    args: { orderId: "A-1002", amount: 5000, currency: "TRY" },
    lane: "wait",
    rule: "large-refunds",
  },
  {
    tool: "refund_order",
    args: { orderId: "A-1003", amount: 120, currency: "TRY" },
    lane: "pass",
    rule: "small-refund-lira",
  },
  {
    tool: "change_address",
    args: { orderId: "A-1002", address: "Example Street 5" },
    lane: "wait",
    rule: "address-changes",
  },
  { tool: "fetch_page", args: { url: "http://169.254.169.254/" }, lane: "stop", rule: "no-internal-pages" },
  { tool: "delete_customer", args: { customerId: "c-02" }, lane: "wait", rule: "" },
];

const $ = (id) => document.getElementById(id);
const make = (tag, text = "", className = "") =>
  Object.assign(document.createElement(tag), { textContent: text, className });

const log = [];
let turn = 0;
let undo = null;

async function hash(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function write(event, who, tool) {
  const entry = { seq: log.length + 1, event: t.events[event], who, tool };
  log.push({ entry, hash: await hash(`${log.at(-1)?.hash ?? "0"}\n${JSON.stringify(entry)}`) });
}

/** The number of the first entry whose hash no longer fits, or 0. */
async function firstBroken() {
  let previous = "0";
  for (const row of log) {
    if (row.hash !== (await hash(`${previous}\n${JSON.stringify(row.entry)}`))) return row.entry.seq;
    previous = row.hash;
  }
  return 0;
}

async function showLog() {
  const broken = await firstBroken();
  $("state").textContent = broken ? t.broken(broken) : t.intact(log.length);
  $("state").classList.toggle("broken", broken > 0);
  $("tamper").textContent = undo ? t.repair : t.tamper;
  $("rows").replaceChildren(
    ...log.slice(-6).map(({ entry, hash }) => {
      const row = make("tr", "", entry.seq === broken ? "broken" : "");
      row.append(
        make("td", String(entry.seq)),
        make("td", entry.event),
        make("td", `${entry.tool}, ${entry.who}`),
        make("td", hash.slice(0, 12)),
      );
      return row;
    }),
  );
}

function addTo(lane, call, note) {
  const item = make("li");
  item.append(make("b", call.tool), make("span", note));
  $(lane).prepend(item);
  while ($(lane).children.length > 3) $(lane).lastChild.remove();
}

function showWaiting(call) {
  const box = $("wait");
  if (!call) {
    const next = make("button", t.next);
    next.onclick = step;
    const buttons = make("div", "", "buttons");
    buttons.append(next);
    const empty = make("div", "", "ticket");
    empty.append(make("p", t.none), buttons);
    box.replaceChildren(empty);
    return;
  }
  const ticket = make("div", "", "ticket");
  const what = make("p");
  what.append(`${t.wants} `, make("b", call.tool));
  const list = make("dl");
  for (const [name, value] of Object.entries(call.args)) list.append(make("dt", name), make("dd", String(value)));
  const buttons = make("div", "", "buttons");
  for (const [event, label, className] of [
    ["approved", t.yes, "yes"],
    ["rejected", t.no, "no"],
  ]) {
    const button = make("button", label, className);
    button.onclick = async () => {
      for (const other of buttons.children) other.disabled = true;
      await write(event, t.you, call.tool);
      addTo(event === "approved" ? "pass" : "stop", call, `${t.events[event]}, ${t.you}`);
      showWaiting(null);
      await showLog();
      box.querySelector("button")?.focus();
    };
    buttons.append(button);
  }
  ticket.append(what, list, buttons);
  box.replaceChildren(ticket);
}

async function step() {
  const call = calls[turn++ % calls.length];
  const event = { pass: "allowed", stop: "blocked", wait: "held" }[call.lane];
  await write(event, call.rule || t.noRule, call.tool);
  if (call.lane === "wait") showWaiting(call);
  else addTo(call.lane, call, call.rule);
  await showLog();
}

$("tamper").onclick = async () => {
  if (undo) {
    log[1].entry = undo;
    undo = null;
  } else {
    undo = log[1].entry;
    log[1].entry = { ...undo, event: t.forged };
  }
  await showLog();
};

(async () => {
  for (let i = 0; i < 3; i++) await step();
})();

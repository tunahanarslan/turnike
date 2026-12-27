import { createContext, useContext } from "react";

export type Language = "en" | "tr";

const en = {
  waiting: "Waiting",
  log: "Log",
  signIn: "Sign in",
  signOut: "Sign out",
  signInWhy: "Agents ask here before they do something that no rule allows. Sign in to answer them.",
  errorSignIn: "The sign in did not finish. Please try again.",
  errorRole:
    "You are signed in, but your account is not allowed to answer agents. Ask the person who manages accounts.",
  noConnection: "No connection to the gateway. This list may be old.",
  nothing: "No agent is waiting.",
  nothingMore: "A new question appears here by itself.",
  wantsTo: (agent: string, tool: string, server: string) => [agent, " wants to use ", tool, " on ", server],
  toolChanged: (tool: string, server: string) => ["The description of ", tool, " on ", server, " needs a look"],
  acceptTool: "Accept this text",
  keepOff: "Keep the tool off",
  toolAccepted: "Accepted. Agents can see and use the tool again.",
  toolStaysOff: "The tool stays off. The same question comes back after a day.",
  asked: (when: string) => `Asked ${when}`,
  ends: (when: string) => `counts as rejected ${when}`,
  noRule: "No rule allows this call, so a person decides.",
  noArgs: "This call has no arguments.",
  emptyText: "empty text",
  asText: "text",
  invisible: "An invisible character that can make a text look like another one",
  note: "Note for the log and the agent (optional)",
  approve: "Approve once",
  reject: "Reject",
  sending: "Sending",
  approvedNow: "Approved. The agent can make exactly this call, once.",
  rejectedNow: "Rejected. The agent is told so.",
  notWaiting: "This call is no longer waiting. Somebody else answered it, or its time was over.",
  failed: "That did not work. Nothing was decided.",
  summary: (n: number) => (n === 1 ? "Daily summary, 1 call" : `Daily summary, ${n} calls`),
  collected: (n: number, when: string) =>
    `${n === 1 ? "1 call of low risk is" : `${n} calls of low risk are`} collected for the summary on ${when}.`,
  showNow: "Show now",
  showLater: "Hide",
  markOne: (n: number, tool: string) => `Mark call ${n} of ${tool}`,
  approveMany: (n: number) => `Approve ${n} marked`,
  rejectMany: (n: number) => `Reject ${n} marked`,
  answeredMany: (how: "approve" | "reject", done: number, missed: number) =>
    `${how === "approve" ? "Approved" : "Rejected"}: ${done}.${missed > 0 ? ` No longer waiting: ${missed}.` : ""}`,
  failedMany: "That did not work. Some of the calls may be answered, the list shows what still waits.",
  earlier: "Answered before",
  status: {
    waiting: "waiting",
    approved: "approved, not used yet",
    used: "approved",
    rejected: "rejected",
    expired: "nobody answered",
  },
  notUsed: "approved, not picked up",
  search: "Search in the log",
  check: "Check the log",
  checking: "Checking",
  checkOk: (n: number) => `All ${n} entries are as they were written.`,
  checkHead: "To notice later that entries at the end were removed, keep this somewhere else:",
  checkBad: (problem: string) => `The log is not intact: ${problem}.`,
  time: "Time",
  agent: "Agent",
  tool: "Tool",
  what: "What happened",
  who: "Who or which rule",
  args: "Arguments",
  foundInAnswer: "Suspicious text in the answer of the tool",
  more: "Older entries",
  nothingFound: "No entries.",
  report: "Report for a spreadsheet (CSV)",
  events: {
    allowed: "allowed",
    blocked: "blocked",
    held: "held",
    approved: "approved",
    rejected: "rejected",
    expired: "time over",
    released: "forwarded",
    finished: "finished",
    failed: "unknown end",
  },
  language: "Türkçe",
};

const tr: typeof en = {
  waiting: "Bekleyenler",
  log: "Günlük",
  signIn: "Giriş yap",
  signOut: "Çıkış yap",
  signInWhy: "Ajanlar, hiçbir kuralın izin vermediği bir şey yapmadan önce buraya sorar. Cevap vermek için giriş yap.",
  errorSignIn: "Giriş tamamlanmadı. Lütfen yeniden dene.",
  errorRole: "Giriş yaptın, ama hesabının ajanlara cevap verme yetkisi yok. Hesapları yöneten kişiye sor.",
  noConnection: "Ağ geçidine ulaşılamıyor. Bu liste eski olabilir.",
  nothing: "Bekleyen ajan yok.",
  nothingMore: "Yeni bir soru gelince burada kendiliğinden görünür.",
  wantsTo: (agent, tool, server) => [agent, ", ", server, " üzerinde ", tool, " aracını kullanmak istiyor"],
  toolChanged: (tool, server) => ["", tool, " aracının açıklamasına bakman gerekiyor. Sunucu: ", server],
  acceptTool: "Bu metni kabul et",
  keepOff: "Araç kapalı kalsın",
  toolAccepted: "Kabul edildi. Ajanlar aracı yeniden görür ve kullanır.",
  toolStaysOff: "Araç kapalı kalıyor. Aynı soru bir gün sonra yeniden gelir.",
  asked: (when) => `${when} sordu`,
  ends: (when) => `${when} reddedilmiş sayılır`,
  noRule: "Bu çağrıya izin veren bir kural yok, bu yüzden bir insan karar verir.",
  noArgs: "Bu çağrının parametresi yok.",
  emptyText: "boş metin",
  asText: "metin",
  invisible: "Bir metni başka gösterebilen görünmez bir karakter",
  note: "Günlük ve ajan için not (isteğe bağlı)",
  approve: "Bir kez onayla",
  reject: "Reddet",
  sending: "Gönderiliyor",
  approvedNow: "Onaylandı. Ajan tam olarak bu çağrıyı bir kez yapabilir.",
  rejectedNow: "Reddedildi. Ajana da böyle söylenir.",
  notWaiting: "Bu çağrı artık beklemiyor. Ya başkası cevapladı ya da süresi doldu.",
  failed: "İşlem olmadı. Hiçbir karar verilmedi.",
  summary: (n) => `Günlük özet, ${n} çağrı`,
  collected: (n, when) => `Düşük riskli ${n} çağrı ${when} özeti için toplanıyor.`,
  showNow: "Şimdi göster",
  showLater: "Gizle",
  markOne: (n, tool) => `${tool} için ${n}. çağrıyı işaretle`,
  approveMany: (n) => `İşaretli ${n} çağrıyı onayla`,
  rejectMany: (n) => `İşaretli ${n} çağrıyı reddet`,
  answeredMany: (how, done, missed) =>
    `${how === "approve" ? "Onaylanan" : "Reddedilen"}: ${done}.${missed > 0 ? ` Artık beklemeyen: ${missed}.` : ""}`,
  failedMany: "İşlem yarım kalmış olabilir. Listede hâlâ duranlar cevaplanmadı.",
  earlier: "Daha önce cevaplananlar",
  status: {
    waiting: "bekliyor",
    approved: "onaylandı, henüz kullanılmadı",
    used: "onaylandı",
    rejected: "reddedildi",
    expired: "kimse cevaplamadı",
  },
  notUsed: "onaylandı, ajan geri gelmedi",
  search: "Günlükte ara",
  check: "Günlüğü denetle",
  checking: "Denetleniyor",
  checkOk: (n) => `${n} kaydın hepsi yazıldığı gibi duruyor.`,
  checkHead: "Sondaki kayıtlar silinirse bunu sonradan fark etmek için şunu başka bir yerde sakla:",
  checkBad: (problem) => `Günlük bozulmuş: ${problem}.`,
  time: "Zaman",
  agent: "Ajan",
  tool: "Araç",
  what: "Ne oldu",
  who: "Kim ya da hangi kural",
  args: "Parametreler",
  foundInAnswer: "Aracın cevabında şüpheli metin",
  more: "Daha eski kayıtlar",
  nothingFound: "Kayıt yok.",
  report: "Tablo programı için rapor (CSV)",
  events: {
    allowed: "izin verildi",
    blocked: "engellendi",
    held: "bekletildi",
    approved: "onaylandı",
    rejected: "reddedildi",
    expired: "süresi doldu",
    released: "iletildi",
    finished: "bitti",
    failed: "sonu bilinmiyor",
  },
  language: "English",
};

export const texts = { en, tr };

const LanguageContext = createContext<Language>("en");
export const LanguageProvider = LanguageContext.Provider;
export const useLanguage = () => useContext(LanguageContext);
export const useTexts = () => texts[useLanguage()];

/** "2 minutes ago", "in 28 minutes" */
export function relative(language: Language, iso: string, now: number): string {
  const seconds = Math.round((Date.parse(iso) - now) / 1000);
  const format = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
  if (Math.abs(seconds) < 60) return format.format(seconds, "second");
  if (Math.abs(seconds) < 3600) return format.format(Math.round(seconds / 60), "minute");
  if (Math.abs(seconds) < 86_400) return format.format(Math.round(seconds / 3600), "hour");
  return format.format(Math.round(seconds / 86_400), "day");
}

export const clock = (language: Language, iso: string) =>
  new Date(iso).toLocaleString(language, { dateStyle: "short", timeStyle: "medium" });

// User-agent / network signals shared by the share-view guard
// (lib/share/view-notify.ts) and the visit classifier (./traffic-class.ts).
// Pure — no DB, no `server-only`.

// Crawlers, unfurlers, monitors, HTTP libraries and browser automation.
// Real browsers never carry any of these tokens. `(?<!cu)`: CUBOT is a phone.
export const AUTOMATION_UA_RE =
  /(?<!cu)bot\b|bot\/|crawler|spider|slurp|preview|fetch|curl|wget|httpclient|http-client|headless|playwright|puppeteer|selenium|webdriver|phantomjs|lighthouse|pagespeed|node(\.js|-fetch)?\/|\bnode\b|undici|axios|python|go-http-client|java\/|okhttp|libwww|scrapy|linkcheck|link-check|monitor|uptime|pingdom|facebookexternalhit|whatsapp|telegram|discord|embedly|skypeuripreview|bitlybot|vkshare|postman|insomnia|google-inspectiontool|googleother|chatgpt-user|claude-user|perplexity-user|screaming frog/i;

/** Loopback, RFC 1918 / ULA / link-local, or unparseable — never a public visitor. */
export function isInternalIp(ip: string): boolean {
  let v = ip.trim().toLowerCase();
  if (v.startsWith("[") && v.includes("]")) v = v.slice(1, v.indexOf("]"));
  if (v.startsWith("::ffff:")) v = v.slice(7);
  if (v === "::1" || v === "::" || v === "localhost" || v === "unknown") return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(:\d+)?$/.exec(v);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return (
      a === 127 || a === 10 || a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (v.includes(":")) return /^(fc|fd|fe8|fe9|fea|feb)/.test(v);
  return true;
}

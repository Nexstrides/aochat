/** HTML written with html`...`: every value put in is escaped, unless it is itself html`...`. */
export class Html {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c]!);

function render(value: unknown): string {
  if (value instanceof Html) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  if (value === null || value === undefined || value === false) return '';
  return escapeHtml(String(value));
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0]!;
  values.forEach((value, i) => {
    out += render(value) + strings[i + 1]!;
  });
  return new Html(out);
}

/** A time as the dashboard shows it, in UTC. */
export function when(ms: number | null | undefined, seconds = false): string {
  if (!ms) return '–';
  return `${new Date(ms).toISOString().slice(0, seconds ? 19 : 16).replace('T', ' ')} UTC`;
}

export function bytes(n: number | null | undefined): string {
  if (!n) return '–';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/** One CSV cell. Text a spreadsheet would run as a formula starts with an apostrophe. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export const STYLE = `
:root { color-scheme: light dark; --bg: #f6f7fb; --fg: #111827; --muted: #6b7280; --card: #fff; --line: #e5e7eb; --accent: #4f46e5; --danger: #b91c1c; }
@media (prefers-color-scheme: dark) { :root { --bg: #0b1020; --fg: #e5e7eb; --muted: #9ca3af; --card: #111827; --line: #1f2937; --accent: #818cf8; --danger: #f87171; } }
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--fg); }
header { display: flex; align-items: center; gap: 24px; padding: 12px 24px; background: var(--card); border-bottom: 1px solid var(--line); flex-wrap: wrap; }
header strong { font-size: 15px; }
nav { display: flex; gap: 16px; align-items: center; flex: 1; flex-wrap: wrap; }
nav a { color: var(--fg); text-decoration: none; }
nav a.on { color: var(--accent); font-weight: 600; }
nav form { margin-left: auto; }
main { max-width: 1200px; margin: 0 auto; padding: 24px; }
h1 { font-size: 20px; margin: 0 0 16px; }
h2 { font-size: 16px; margin: 28px 0 12px; }
a { color: var(--accent); }
.note { border: 1px solid var(--line); background: var(--card); border-radius: 8px; padding: 10px 14px; color: var(--muted); margin-bottom: 20px; }
.done { border-color: var(--accent); color: var(--fg); }
.error { border-color: var(--danger); color: var(--danger); }
.stats { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 12px; margin-bottom: 24px; }
.stat { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; }
.stat b { display: block; font-size: 20px; }
.stat span { color: var(--muted); font-size: 12px; }
table { width: 100%; border-collapse: collapse; background: var(--card); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: 12px; color: var(--muted); font-weight: 600; }
tr:last-child td { border-bottom: 0; }
td.num { text-align: right; white-space: nowrap; }
.muted { color: var(--muted); }
.tag { display: inline-block; padding: 0 8px; border-radius: 999px; font-size: 12px; border: 1px solid var(--line); }
.tag.on { border-color: #16a34a; color: #16a34a; }
.tag.off { color: var(--muted); }
.tag.disabled { border-color: var(--danger); color: var(--danger); }
form.filters { display: flex; gap: 8px; flex-wrap: wrap; align-items: end; margin-bottom: 16px; }
label { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
input, select, button { font: inherit; padding: 6px 10px; border-radius: 6px; border: 1px solid var(--line); background: var(--card); color: var(--fg); }
button, .button { cursor: pointer; background: var(--accent); border-color: var(--accent); color: #fff; text-decoration: none; display: inline-block; padding: 6px 12px; border-radius: 6px; }
button.plain { background: none; border: 0; color: var(--fg); padding: 0; }
.button.secondary { background: none; color: var(--fg); border: 1px solid var(--line); }
button.danger, .button.danger { background: var(--danger); border-color: var(--danger); }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
.pages { display: flex; gap: 12px; align-items: center; margin-top: 12px; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 20px; background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 14px; margin: 0; }
dt { color: var(--muted); }
dd { margin: 0; word-break: break-all; }
.login { max-width: 360px; margin: 10vh auto; background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 24px; display: grid; gap: 14px; }
.login h1 { margin: 0; }
.stack { display: grid; gap: 12px; max-width: 420px; }
`;

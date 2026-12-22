// A terminal screen with ANSI colours (herdr pane read --format ansi) as HTML. Text is escaped before anything
// else; only SGR sequences (colours, bold, dim, italic, underline, inverse) become spans, every other escape is
// dropped, so nothing from the terminal can reach the page as markup.

const BASE = ["#2e3436", "#cc0000", "#4e9a06", "#c4a000", "#3465a4", "#75507b", "#06989a", "#d3d7cf"];
const BRIGHT = ["#555753", "#ef2929", "#8ae234", "#fce94f", "#729fcf", "#ad7fa8", "#34e2e2", "#eeeeec"];

function color256(n: number): string | undefined {
  if (n < 0 || n > 255) return undefined;
  if (n < 8) return BASE[n];
  if (n < 16) return BRIGHT[n - 8];
  if (n < 232) {
    const v = n - 16;
    const level = (x: number) => (x === 0 ? 0 : 55 + x * 40);
    return `rgb(${level(Math.floor(v / 36))},${level(Math.floor(v / 6) % 6)},${level(v % 6)})`;
  }
  const g = 8 + (n - 232) * 10;
  return `rgb(${g},${g},${g})`;
}

interface Style {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
}

function apply(style: Style, params: number[]): Style {
  const next = { ...style };
  for (let i = 0; i < params.length; i++) {
    const p = params[i]!;
    if (p === 0) for (const key of Object.keys(next) as (keyof Style)[]) delete next[key];
    else if (p === 1) next.bold = true;
    else if (p === 2) next.dim = true;
    else if (p === 3) next.italic = true;
    else if (p === 4) next.underline = true;
    else if (p === 7) next.inverse = true;
    else if (p === 22) delete next.bold, delete next.dim;
    else if (p === 23) delete next.italic;
    else if (p === 24) delete next.underline;
    else if (p === 27) delete next.inverse;
    else if (p >= 30 && p <= 37) next.fg = BASE[p - 30];
    else if (p >= 90 && p <= 97) next.fg = BRIGHT[p - 90];
    else if (p === 39) delete next.fg;
    else if (p >= 40 && p <= 47) next.bg = BASE[p - 40];
    else if (p >= 100 && p <= 107) next.bg = BRIGHT[p - 100];
    else if (p === 49) delete next.bg;
    else if ((p === 38 || p === 48) && params[i + 1] === 5) {
      const c = color256(params[i + 2] ?? -1);
      if (c) next[p === 38 ? "fg" : "bg"] = c;
      i += 2;
    } else if ((p === 38 || p === 48) && params[i + 1] === 2) {
      const [r, g, b] = [params[i + 2] ?? 0, params[i + 3] ?? 0, params[i + 4] ?? 0].map((v) => Math.max(0, Math.min(255, v)));
      next[p === 38 ? "fg" : "bg"] = `rgb(${r},${g},${b})`;
      i += 4;
    }
  }
  return next;
}

function css(style: Style): string {
  let fg = style.fg;
  let bg = style.bg;
  if (style.inverse) [fg, bg] = [bg ?? "#eeeeec", fg ?? "#16181a"];
  const parts: string[] = [];
  if (fg) parts.push(`color:${fg}`);
  if (bg) parts.push(`background:${bg}`);
  if (style.bold) parts.push("font-weight:700");
  if (style.dim) parts.push("opacity:.65");
  if (style.italic) parts.push("font-style:italic");
  if (style.underline) parts.push("text-decoration:underline");
  return parts.join(";");
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** HTML for a <pre>: escaped text, SGR colours as spans, other escapes and carriage returns removed. */
export function ansiToHtml(input: string): string {
  // OSC (…BEL or …ST), then CSI sequences other than SGR, then lone escapes and CRs.
  const text = input
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[A-Za-ln-z@`]/g, "")
    .replace(/\r/g, "");
  let html = "";
  let style: Style = {};
  let open = false;
  const pattern = /\x1b\[([0-9;]*)m/g;
  let last = 0;
  const emit = (chunk: string) => {
    const clean = chunk.replace(/\x1b[^[]?/g, "");
    if (!clean) return;
    html += escapeHtml(clean);
  };
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    emit(text.slice(last, m.index));
    last = pattern.lastIndex;
    const params = m[1] === "" ? [0] : m[1]!.split(";").map((v) => Number(v) || 0);
    style = apply(style, params);
    if (open) html += "</span>";
    const rule = css(style);
    open = rule !== "";
    if (open) html += `<span style="${rule}">`;
  }
  emit(text.slice(last));
  if (open) html += "</span>";
  return html;
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]!);
}

/** Markup that is already safe; only produced by html`` or raw(). */
export class SafeHtml {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

export function raw(value: string): SafeHtml {
  return new SafeHtml(value);
}

/** Tagged template that escapes every interpolation unless it is SafeHtml. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0] ?? '';
  values.forEach((value, index) => {
    out += renderValue(value) + (strings[index + 1] ?? '');
  });
  return new SafeHtml(out);
}

function renderValue(value: unknown): string {
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(renderValue).join('');
  if (value === null || value === undefined || value === false) return '';
  return escapeHtml(value);
}

const STATUS_CLASS: Record<string, string> = {
  APPROVED: 'ok', STALE: 'warn', PENDING_REVIEW: 'info', PROPOSED: 'info',
  QUARANTINED: 'danger', REJECTED: 'danger', SUPERSEDED: 'muted', DECIDED: 'muted',
};

export function badge(status: string): SafeHtml {
  return html`<span class="badge ${STATUS_CLASS[status] ?? 'muted'}">${status}</span>`;
}

export interface LayoutOptions {
  title: string;
  body: SafeHtml;
  identity?: { actorId: string } | null;
  csrf?: string;
}

const STYLE = `
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; }
  header { display: flex; gap: 1rem; align-items: center; padding: .6rem 1rem; border-bottom: 1px solid #8884; }
  header a { color: inherit; font-weight: 600; text-decoration: none; }
  header nav a { margin-right: .8rem; font-weight: 400; }
  main { max-width: 60rem; margin: 1.5rem auto; padding: 0 1rem; }
  .badge { display: inline-block; padding: 0 .4rem; border-radius: .6rem; font-size: .75rem; border: 1px solid; }
  .badge.ok { color: #157347; border-color: #157347; } .badge.warn { color: #b58105; border-color: #b58105; }
  .badge.info { color: #0d6efd; border-color: #0d6efd; } .badge.danger { color: #dc3545; border-color: #dc3545; }
  .badge.muted { color: #6c757d; border-color: #6c757d; }
  table { border-collapse: collapse; width: 100%; } td, th { text-align: left; padding: .3rem .5rem; border-bottom: 1px solid #8883; vertical-align: top; }
  code, pre { font-family: ui-monospace, monospace; font-size: .85rem; } pre { white-space: pre-wrap; background: #8881; padding: .6rem; }
  form.inline { display: inline; margin-left: auto; } .error { color: #dc3545; } .muted { color: #6c757d; }
  textarea { width: 100%; min-height: 4rem; } input[type=password], input[type=search] { min-width: 20rem; }
`;

export function layout(options: LayoutOptions): string {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${options.title} · Company Brain</title>
<style>${raw(STYLE)}</style>
</head>
<body>
<header>
  <a href="/ui">Company Brain</a>
  ${options.identity ? html`<nav><a href="/ui/search">Search</a><a href="/ui/review">Review</a><a href="/ui/entities">Entities</a><a href="/ui/agents">Agents</a><a href="/ui/usage">Usage</a><a href="/ui/permissions">Permissions</a><a href="/ui/audit">Audit</a><a href="/ui/maintenance">Maintenance</a></nav>
  <form method="post" action="/ui/logout" class="inline">
    <input type="hidden" name="csrf" value="${options.csrf ?? ''}">
    <button type="submit">Log out</button>
  </form>` : ''}
</header>
<main>${options.body}</main>
</body>
</html>`.value;
}

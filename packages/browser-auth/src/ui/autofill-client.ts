import { BrowserSession } from "@harness/browser-proxy/contract";
import { inject } from "@harness/di";
import type { DetectedLoginForm } from "../contract.ts";

export interface FillLoginFormParams {
  readonly username?: string;
  readonly password?: string;
  readonly formIndex?: number;
  readonly blur?: boolean;
}

export interface FillLoginFormResult {
  readonly filled: boolean;
  readonly usernameFilled: boolean;
  readonly passwordFilled: boolean;
}

const LOGIN_FORM_DISCOVERY_HELPER = `
  const USERNAME_TYPES = new Set(['text', 'email', 'tel', '']);
  const USERNAME_HINT = /(user|login|email|account|identifier|handle|phone|member)/i;
  const formGetAttribute =
    typeof HTMLFormElement !== 'undefined' && HTMLFormElement.prototype && HTMLFormElement.prototype.getAttribute;

  function getShadow(el) {
    if (!el) return null;
    if (el.shadowRoot) return el.shadowRoot;
    return null;
  }

  function isVisible(el) {
    if (!el || el.disabled || el.hidden) return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (rect && rect.width <= 0 && rect.height <= 0 && (el.offsetWidth || 0) <= 0 && (el.offsetHeight || 0) <= 0) return false;
    return true;
  }

  function collectInputs(root, out = [], seen = new Set()) {
    if (!root || seen.has(root) || !root.querySelectorAll) return out;
    seen.add(root);
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName && el.tagName.toUpperCase() === 'INPUT') out.push(el);
      const sr = getShadow(el);
      if (sr) collectInputs(sr, out, seen);
    }
    return out;
  }

  function scoreUser(el) {
    const ac = String(el.autocomplete || (el.getAttribute && el.getAttribute('autocomplete')) || '').toLowerCase();
    const type = String(el.type || (el.getAttribute && el.getAttribute('type')) || '').toLowerCase();
    const hints = [el.name, el.id, el.placeholder, el.getAttribute && el.getAttribute('aria-label'), ac].filter(Boolean).join(' ');
    let s = 0;
    if (ac.includes('username') || ac.includes('email')) s += 5;
    if (type === 'email') s += 4;
    if (USERNAME_HINT.test(hints)) s += 3;
    return s;
  }

  function findLoginForms() {
    const allInputs = collectInputs(document);
    const pwdInputs = allInputs.filter((el) => String(el.type || '').toLowerCase() === 'password' && isVisible(el));
    return pwdInputs.map((pwdEl, formIndex) => {
      const form = pwdEl.form || (pwdEl.closest && pwdEl.closest('form')) || null;
      const pool = form ? collectInputs(form) : allInputs;
      const search = pool.includes(pwdEl) ? pool : allInputs;
      const pwdIdx = search.indexOf(pwdEl);
      const cands = [];
      for (let i = 0; i < search.length; i++) {
        const el = search[i];
        if (el === pwdEl || el.readOnly) continue;
        const type = String(el.type || 'text').toLowerCase();
        if (!USERNAME_TYPES.has(type) || !isVisible(el)) continue;
        const before = pwdIdx === -1 || i < pwdIdx;
        cands.push({ el, score: scoreUser(el) + (before ? 2 : 0), before, dist: pwdIdx === -1 ? i : Math.abs(pwdIdx - i) });
      }
      cands.sort((a, b) => b.score - a.score || (a.before === b.before ? a.dist - b.dist : a.before ? -1 : 1));
      const userEl = cands.length ? cands[0].el : null;
      return { formIndex, form, userEl, pwdEl };
    });
  }
`;

function buildDetectLoginFormsScript(): string {
  return `(() => {${LOGIN_FORM_DISCOVERY_HELPER}
  return findLoginForms().map(({ formIndex, form, userEl, pwdEl }) => {
    const anchor = userEl || pwdEl;
    const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { top: 0, left: 0, width: 0, height: 0 };
    const action = form
      ? (formGetAttribute ? formGetAttribute.call(form, 'action') : (form.getAttribute ? form.getAttribute('action') : null))
      : null;
    return {
      formIndex,
      hasUsername: Boolean(userEl),
      hasPassword: true,
      usernameName: (userEl && (userEl.name || userEl.id)) || null,
      usernameAutocomplete: (userEl && (userEl.autocomplete || (userEl.getAttribute && userEl.getAttribute('autocomplete')))) || null,
      passwordName: pwdEl.name || pwdEl.id || null,
      action: action || null,
      rect: { top: Math.round(r.top || 0), left: Math.round(r.left || 0), width: Math.round(r.width || 0), height: Math.round(r.height || 0) },
    };
  });
})()`;
}

function buildFillLoginFormBody(): string {
  return `${LOGIN_FORM_DISCOVERY_HELPER}
  const args = __args[0] || {};
  function isSafeFormAction(form) {
    if (!form) return true;
    const rawAction = formGetAttribute
      ? formGetAttribute.call(form, 'action')
      : (form.getAttribute ? form.getAttribute('action') : null);
    if (!rawAction || !String(rawAction).trim()) return true;
    try {
      const resolved = new URL(String(rawAction).trim(), location.href);
      return resolved.origin === location.origin;
    } catch {
      return false;
    }
  }
  function setValueSafe(el, value, doBlur) {
    if (!el) return false;
    const str = String(value);
    if (typeof el.focus === 'function') el.focus();
    const prev = el.value;
    let proto = Object.getPrototypeOf(el);
    let setter = null;
    while (proto && proto !== Object.prototype) {
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') { setter = desc.set; break; }
      proto = Object.getPrototypeOf(proto);
    }
    if (setter) setter.call(el, str);
    else el.value = str;
    if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
      el._valueTracker.setValue(prev);
    }
    const inputEv = typeof InputEvent === 'function'
      ? new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: str })
      : new Event('input', { bubbles: true, cancelable: true });
    el.dispatchEvent(inputEv);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (doBlur && typeof el.blur === 'function') el.blur();
    return true;
  }

  const forms = findLoginForms();
  const target = forms[args.formIndex] || forms[0];
  if (!target || !isSafeFormAction(target.form)) {
    return { filled: false, usernameFilled: false, passwordFilled: false };
  }

  const usernameFilled = args.username !== null && target.userEl ? setValueSafe(target.userEl, args.username, args.blur) : false;
  const passwordFilled = args.password !== null ? setValueSafe(target.pwdEl, args.password, args.blur) : false;
  return { filled: usernameFilled || passwordFilled, usernameFilled, passwordFilled };`;
}

export async function detectLoginFormsForSession(
  session: BrowserSession,
): Promise<readonly DetectedLoginForm[]> {
  const res = await session.eval<readonly DetectedLoginForm[]>(buildDetectLoginFormsScript());
  if (!res.ok || !Array.isArray(res.value)) {
    return [];
  }
  return res.value;
}

export async function fillLoginFormForSession(
  session: BrowserSession,
  params: FillLoginFormParams,
): Promise<FillLoginFormResult> {
  const payload = {
    username: params.username ?? null,
    password: params.password ?? null,
    formIndex: params.formIndex ?? 0,
    blur: Boolean(params.blur),
  };
  const res = await session.eval<Partial<FillLoginFormResult>>(buildFillLoginFormBody(), {
    args: [payload],
  });
  if (!res.ok || !res.value || typeof res.value !== "object") {
    return { filled: false, usernameFilled: false, passwordFilled: false };
  }
  return {
    filled: Boolean(res.value.filled),
    usernameFilled: Boolean(res.value.usernameFilled),
    passwordFilled: Boolean(res.value.passwordFilled),
  };
}

export class BrowserAutofillService {
  private readonly session = inject(BrowserSession);

  detectLoginForms(): Promise<readonly DetectedLoginForm[]> {
    return detectLoginFormsForSession(this.session);
  }

  fillLoginForm(params: FillLoginFormParams): Promise<FillLoginFormResult> {
    return fillLoginFormForSession(this.session, params);
  }
}

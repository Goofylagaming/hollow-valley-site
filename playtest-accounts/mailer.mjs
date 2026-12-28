// Sends the 6-digit login code. Resend is used when RESEND_API_KEY is set;
// otherwise codes are only kept in memory for a preview or for tests.
import { CODE_MINUTES } from './core.mjs';

export function codeEmail(code) {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  return {
    subject: `${spaced} is your Primalbound login code`,
    text: `Your Primalbound playtest login code is ${spaced}.\n\nIt works once and runs out in ${CODE_MINUTES} minutes.\n\nIf you did not ask for this, you can ignore this email. Nobody can log in without the code.\n\nHollow Valley Studios`,
    html: `<div style="font-family:Arial,sans-serif;font-size:16px;color:#1c1a17;max-width:480px">
<p>Your Primalbound playtest login code is</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:4px;margin:16px 0">${spaced}</p>
<p>It works once and runs out in ${CODE_MINUTES} minutes.</p>
<p style="color:#6b655c;font-size:14px">If you did not ask for this, you can ignore this email. Nobody can log in without the code.</p>
<p style="color:#6b655c;font-size:14px">Hollow Valley Studios</p></div>`
  };
}

export function resendMailer({ apiKey, from, fetchImpl = fetch }) {
  if (!apiKey || !from) throw new Error('Resend needs RESEND_API_KEY and PLAYTEST_MAIL_FROM.');
  return {
    kind: 'resend',
    async sendCode(email, code) {
      const response = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [email], ...codeEmail(code) }),
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) throw new Error(`Resend answered ${response.status}`);
    }
  };
}

// Preview and test mailer: nothing leaves the server. The newest code per
// email is kept so a preview page (or a test) can read it back.
export function memoryMailer() {
  const codes = new Map();
  return {
    kind: 'memory',
    codes,
    async sendCode(email, code) { codes.set(email.toLowerCase(), code); },
    take(email) { const code = codes.get(email.toLowerCase()); codes.delete(email.toLowerCase()); return code; }
  };
}

// Used until an email service is connected: nobody can log in, and the page
// says why. Safer than showing codes on a public address.
export function offMailer() {
  return {
    kind: 'off',
    async sendCode() { throw new Error('no email service is connected'); }
  };
}

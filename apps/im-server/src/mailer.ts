import nodemailer from 'nodemailer';
import type { AuthServerConfig } from './auth-config.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/** Create the configured outbound mail transport, or null when mail is disabled. */
export function createMailer(config: AuthServerConfig): Mailer | null {
  if (config.mailerProvider === 'none') return null;
  const from = config.mailFrom!;
  if (config.mailerProvider === 'resend') {
    const apiKey = config.resendApiKey!;
    return {
      async send(message: MailMessage): Promise<void> {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            html: message.html,
          }),
        });
        if (!res.ok) {
          throw new Error(`resend delivery failed with status ${res.status}`);
        }
      },
    };
  }
  const smtp = config.smtp!;
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass ?? '' } } : {}),
  });
  return {
    async send(message: MailMessage): Promise<void> {
      await transport.sendMail({
        from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
    },
  };
}

function isZh(locale: string | undefined): boolean {
  return (locale ?? '').toLowerCase().startsWith('zh');
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

function wrapHtml(title: string, intro: string, code: string | null, footer: string): string {
  const codeBlock = code
    ? `<p style="margin:24px 0;font-size:28px;font-weight:700;letter-spacing:6px;color:#302049;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(code)}</p>`
    : '';
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1f1630;">
  <h2 style="margin:0 0 12px;font-size:20px;color:#302049;">${escapeHtml(title)}</h2>
  <p style="margin:0 0 16px;font-size:14px;line-height:1.6;">${escapeHtml(intro)}</p>
  ${codeBlock}
  <p style="margin:16px 0 0;font-size:12px;line-height:1.6;color:#6e6080;">${escapeHtml(footer)}</p>
</div>`;
}

/** Build a localized email containing a 6-digit verification or password-reset code. */
export function renderEmailCodeMessage(params: {
  purpose: 'register' | 'password_reset' | 'bind_email';
  to: string;
  code: string;
  locale?: string;
  expiresMinutes?: number;
}): MailMessage {
  const zh = isZh(params.locale);
  const mins = params.expiresMinutes ?? 15;
  if (params.purpose === 'register') {
    const subject = zh ? `Crewden 注册验证码：${params.code}` : `Your Crewden verification code: ${params.code}`;
    const title = zh ? '验证你的邮箱' : 'Verify your email';
    const intro = zh
      ? `请使用下方 6 位验证码完成 Crewden 账号注册（${mins} 分钟内有效）：`
      : `Use the 6-digit code below to finish creating your Crewden account (valid for ${mins} minutes):`;
    const footer = zh ? '如果这不是你的操作，请忽略此邮件。' : 'If you did not request this, you can safely ignore this email.';
    return { to: params.to, subject, text: `${intro}\n\n${params.code}\n\n${footer}`, html: wrapHtml(title, intro, params.code, footer) };
  }
  if (params.purpose === 'password_reset') {
    const subject = zh ? `Crewden 密码重置验证码：${params.code}` : `Your Crewden password reset code: ${params.code}`;
    const title = zh ? '重置你的密码' : 'Reset your password';
    const intro = zh
      ? `请使用下方 6 位验证码重置你的 Crewden 密码（${mins} 分钟内有效）：`
      : `Use the 6-digit code below to reset your Crewden password (valid for ${mins} minutes):`;
    const footer = zh ? '如果这不是你的操作，请忽略此邮件，你的密码不会被修改。' : 'If you did not request a password reset, ignore this email and your password will stay unchanged.';
    return { to: params.to, subject, text: `${intro}\n\n${params.code}\n\n${footer}`, html: wrapHtml(title, intro, params.code, footer) };
  }
  const subject = zh ? `Crewden 邮箱绑定验证码：${params.code}` : `Verify your new Crewden email: ${params.code}`;
  const title = zh ? '确认绑定新邮箱' : 'Confirm your email address';
  const intro = zh
    ? `请使用下方 6 位验证码确认绑定此邮箱到你的 Crewden 账号（${mins} 分钟内有效）：`
    : `Use the 6-digit code below to verify this email address on your Crewden account (valid for ${mins} minutes):`;
  const footer = zh ? '如果这不是你的操作，请忽略此邮件。' : 'If you did not request this, you can safely ignore this email.';
  return { to: params.to, subject, text: `${intro}\n\n${params.code}\n\n${footer}`, html: wrapHtml(title, intro, params.code, footer) };
}

/** Build a localized security notice sent after a password reset completes. */
export function renderPasswordChangedNotice(params: { to: string; locale?: string }): MailMessage {
  const zh = isZh(params.locale);
  const subject = zh ? 'Crewden 安全提醒：你的密码已重置' : 'Crewden security notice: your password was reset';
  const title = zh ? '密码已重置' : 'Your password was reset';
  const intro = zh
    ? '你的 Crewden 账号密码刚刚完成重置，此前所有设备上的登录会话均已退出。'
    : 'Your Crewden account password was just reset, and all previous sessions on other devices have been signed out.';
  const footer = zh ? '如果这不是你本人操作，请尽快联系管理员或重新重置密码。' : 'If you did not do this, reset your password again or contact your administrator right away.';
  return { to: params.to, subject, text: `${intro}\n\n${footer}`, html: wrapHtml(title, intro, null, footer) };
}

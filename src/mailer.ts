import nodemailer from 'nodemailer';
import type { Config } from './config.js';

export interface MailMessage { to: string[]; subject: string; text: string; html?: string }

/** Pengiriman email di balik interface supaya tes tidak menyentuh jaringan. */
export interface MailGateway { send(message: MailMessage): Promise<void> }

export function smtpMailGateway(config: Config): MailGateway | undefined {
  if (!config.SMTP_HOST || !config.SMTP_USER || !config.SMTP_PASSWORD) return undefined;
  const from = config.MAIL_FROM ?? config.SMTP_USER;
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_PORT === 465,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASSWORD },
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
  });
  return {
    async send({ to, subject, text, html }) {
      // Penerima disebar lewat BCC supaya alamat pembeli dan admin tidak saling terlihat.
      await transport.sendMail({ from: `Lunika Studio <${from}>`, to: from, bcc: to, subject, text, html });
    },
  };
}

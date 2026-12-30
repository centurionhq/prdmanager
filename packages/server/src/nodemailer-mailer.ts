/**
 * `Mailer` backed by nodemailer 10.0.9's SMTP transport (SDD-006 §Autenticación, WO-096): mailpit in
 * dev, real SMTP in production, both configured from `env.smtp` (see `./env.ts`). `FakeMailer`
 * (`./mailer.ts`) is what tests use instead.
 */
import type { Transporter } from 'nodemailer';
import type { SmtpEnv } from './env.js';
import type { Mailer, MailMessage } from './mailer.js';

export class NodemailerMailer implements Mailer {
  private transporter?: Promise<Transporter>;

  constructor(private readonly smtp: SmtpEnv) {}

  /** nodemailer is loaded by the first mail, not at boot (SDD-177). */
  private connect(): Promise<Transporter> {
    const { host, port, secure, user, pass } = this.smtp;
    return (this.transporter ??= import('nodemailer').then(({ default: nodemailer }) =>
      nodemailer.createTransport({ host, port, secure, auth: user && pass ? { user, pass } : undefined }),
    ));
  }

  async sendMail(message: MailMessage): Promise<void> {
    const transporter = await this.connect();
    await transporter.sendMail({
      from: this.smtp.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import * as fs from 'fs';
import * as path from 'path';
import { formatDdMmmYyyy } from '../common/format-date.util';
import type { MonthlyHREmail, MonthlyReviewEmail } from './monthly-timesheet-email.types';
import type { SalaryReversalHREmail, SalaryReversalReviewEmail } from './salary-reversal-email.types';

/** Template keys whose values are pre-built HTML fragments (see renderTemplate). */
const RAW_HTML_KEY = /^(rows|.+Row|.+Block|.+Note)$/;

@Injectable()
export class EmailService {
  private transporter: nodemailer.Transporter;
  private trackerTransporter?: nodemailer.Transporter;
  private readonly logger = new Logger(EmailService.name);

  constructor(private configService: ConfigService) {
    this.transporter = nodemailer.createTransport({
      host: this.configService.get<string>('SMTP_HOST'),
      port: this.configService.get<number>('SMTP_PORT'),
      secure: this.configService.get<number>('SMTP_PORT') === 465,
      auth: {
        user: this.configService.get<string>('SMTP_USER'),
        pass: this.configService.get<string>('SMTP_PASS'),
      },
    });

    // Dedicated sender for the Delivery Tracker weekly status mails. Only built
    // when TRACKER_SMTP_HOST is set; otherwise tracker mails use the default sender.
    const trackerHost = this.configService.get<string>('TRACKER_SMTP_HOST');
    if (trackerHost) {
      const trackerPort = Number(this.configService.get('TRACKER_SMTP_PORT') ?? 587);
      this.trackerTransporter = nodemailer.createTransport({
        host: trackerHost,
        port: trackerPort,
        secure: trackerPort === 465,
        auth: {
          user: this.configService.get<string>('TRACKER_SMTP_USER'),
          pass: this.configService.get<string>('TRACKER_SMTP_PASS'),
        },
      });
    }
  }

  async send(
    to: string,
    subject: string,
    htmlBody: string,
    cc?: string | string[],
    // RFC 5322 threading headers. Supplying our own messageId on the first mail
    // lets a later reply reference it deterministically; inReplyTo/references
    // are what group the reply into the same conversation.
    thread?: { messageId?: string; inReplyTo?: string; references?: string | string[] },
    attachments?: { filename: string; content: Buffer; contentType?: string }[],
    // 'tracker' sends via the Delivery Tracker mailbox (TRACKER_SMTP_*).
    sender?: 'tracker',
  ) {
    try {
      // Microsoft Graph (MS_* settings) is the default channel when configured.
      // Tracker mails and threaded replies need SMTP (custom From / RFC threading headers).
      if (this.graphConfig() && sender !== 'tracker' && !thread?.inReplyTo && !thread?.references) {
        const info = await this.sendViaGraph(to, subject, htmlBody, cc, attachments, thread?.messageId);
        this.logger.log(`Email sent via Microsoft Graph: ${info.messageId}`);
        return info;
      }

      const useTracker = sender === 'tracker' && !!this.trackerTransporter;
      const message = {
        to,
        ...(cc && (Array.isArray(cc) ? cc.length : cc) ? { cc } : {}),
        subject,
        html: htmlBody,
        ...(thread?.messageId ? { messageId: thread.messageId } : {}),
        ...(thread?.inReplyTo ? { inReplyTo: thread.inReplyTo } : {}),
        ...(thread?.references ? { references: thread.references } : {}),
        ...(attachments?.length ? { attachments } : {}),
      };

      let info: nodemailer.SentMessageInfo;
      if (useTracker) {
        const trackerFrom = `"${this.configService.get<string>('TRACKER_SMTP_FROM_NAME') ?? 'Newel Weekly Status Update'}" <${
          this.configService.get<string>('TRACKER_SMTP_FROM') ??
          this.configService.get<string>('TRACKER_SMTP_USER')
        }>`;
        try {
          info = await this.trackerTransporter!.sendMail({ from: trackerFrom, ...message });
        } catch (trackerError) {
          // The tracker mailbox can't send (bad credentials, SMTP AUTH disabled, no
          // send-as permission, host unreachable). Fall back to the default sender
          // so the weekly report still goes out. Errors about the message itself
          // (e.g. a rejected recipient) are not retried — a second sender would fail
          // identically.
          if (!this.isSenderUnavailable(trackerError)) throw trackerError;
          this.logger.warn(
            `Tracker mailbox could not send (${this.describeError(trackerError)}); falling back to the default sender`,
          );
          info = await this.transporter.sendMail({ from: this.fallbackFrom(), ...message });
        }
      } else {
        info = await this.transporter.sendMail({ from: this.configService.get<string>('SMTP_FROM'), ...message });
      }
      this.logger.log(`Email sent: ${info.messageId}`);
      return info;
    } catch (error) {
      this.logger.error(`Failed to send email to ${to}:`, error);
      throw error;
    }
  }

  private graphToken?: { value: string; expiresAt: number };

  /** Graph settings, or null unless all four MS_* values are present. */
  private graphConfig(): { tenantId: string; clientId: string; clientSecret: string; mailbox: string } | null {
    const read = (key: string) => String(this.configService.get<string>(key) ?? '').trim();
    const tenantId = read('MS_TENANT_ID');
    const clientId = read('MS_CLIENT_ID');
    const clientSecret = read('MS_CLIENT_SECRET');
    const mailbox = read('MS_SHARED_MAILBOX');
    return tenantId && clientId && clientSecret && mailbox ? { tenantId, clientId, clientSecret, mailbox } : null;
  }

  private graphError(message: string, extra: { responseCode?: number; code?: string }): Error {
    return Object.assign(new Error(message), extra);
  }

  /** App-only (client credentials) token, cached until shortly before it expires. */
  private async getGraphToken(cfg: NonNullable<ReturnType<EmailService['graphConfig']>>): Promise<string> {
    if (this.graphToken && this.graphToken.expiresAt > Date.now() + 60_000) return this.graphToken.value;
    let res: Response;
    try {
      res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          scope: 'https://graph.microsoft.com/.default',
          grant_type: 'client_credentials',
        }),
      });
    } catch (error) {
      throw this.graphError(`Microsoft token request failed: ${(error as Error).message}`, { code: 'ECONNECTION' });
    }
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!res.ok || !body.access_token) {
      // Never log the secret; Microsoft's description names the problem (bad secret, wrong tenant...).
      throw this.graphError(`Microsoft token request rejected (${res.status}): ${body.error_description ?? 'no detail'}`.split('\r')[0], {
        code: 'EAUTH',
        responseCode: res.status,
      });
    }
    this.graphToken = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }

  private async sendViaGraph(
    to: string,
    subject: string,
    htmlBody: string,
    cc: string | string[] | undefined,
    attachments: { filename: string; content: Buffer; contentType?: string }[] | undefined,
    messageId?: string,
  ): Promise<{ messageId: string }> {
    const cfg = this.graphConfig()!;
    const recipients = (value: string | string[] | undefined) =>
      (Array.isArray(value) ? value : value ? [value] : [])
        .flatMap((entry) => entry.split(','))
        .map((address) => address.trim())
        .filter(Boolean)
        .map((address) => ({ emailAddress: { address } }));
    const payload = {
      message: {
        subject,
        body: { contentType: 'HTML', content: htmlBody },
        toRecipients: recipients(to),
        ccRecipients: recipients(cc),
        ...(attachments?.length
          ? {
              attachments: attachments.map((file) => ({
                '@odata.type': '#microsoft.graph.fileAttachment',
                name: file.filename,
                contentType: file.contentType ?? 'application/octet-stream',
                contentBytes: file.content.toString('base64'),
              })),
            }
          : {}),
      },
      saveToSentItems: true,
    };

    for (let attempt = 0; ; attempt++) {
      const token = await this.getGraphToken(cfg);
      let res: Response;
      try {
        res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(cfg.mailbox)}/sendMail`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch (error) {
        throw this.graphError(`Microsoft Graph request failed: ${(error as Error).message}`, { code: 'ECONNECTION' });
      }
      if (res.status === 202) {
        // Graph does not return a message id; use ours (or a generated reference) for tracking.
        return { messageId: messageId ?? `graph-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` };
      }
      if (res.status === 401 && attempt === 0) {
        this.graphToken = undefined; // expired/revoked token: fetch a fresh one once
        continue;
      }
      const detail = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      throw this.graphError(
        `Microsoft Graph sendMail failed (${res.status} ${detail.error?.code ?? ''}): ${detail.error?.message ?? 'no detail'}`,
        { responseCode: res.status, ...(res.status === 401 || res.status === 403 ? { code: 'EAUTH' } : {}) },
      );
    }
  }

  /**
   * True when the sending mailbox itself is the problem — connection/DNS/timeout
   * failures, rejected credentials (SMTP 530/534/535) or a policy block such as
   * "SmtpClientAuthentication is disabled" / "not allowed to send as" (enhanced
   * status 5.7.x). Anything about the message or recipient returns false.
   */
  private isSenderUnavailable(error: unknown): boolean {
    const e = error as { code?: string; responseCode?: number; response?: string };
    const transportCodes = ['EAUTH', 'ECONNECTION', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ENOTFOUND', 'ETLS'];
    if (e?.code && transportCodes.includes(e.code)) return true;
    if (e?.responseCode && [530, 534, 535].includes(e.responseCode)) return true;
    return /\b5\.7\.\d{1,3}\b/.test(e?.response ?? '');
  }

  private describeError(error: unknown): string {
    const e = error as { code?: string; responseCode?: number; message?: string };
    return [e?.code, e?.responseCode, e?.message].filter(Boolean).join(' ');
  }

  /** Default sender for the fallback: SMTP_FROM, else FROM_EMAIL, else the SMTP login. */
  private fallbackFrom(): string | undefined {
    const smtpFrom = this.configService.get<string>('SMTP_FROM');
    if (smtpFrom) return smtpFrom;
    const address = this.configService.get<string>('FROM_EMAIL') ?? this.configService.get<string>('SMTP_USER');
    if (!address) return undefined;
    return `"${this.configService.get<string>('TRACKER_SMTP_FROM_NAME') ?? 'Newel Weekly Status Update'}" <${address}>`;
  }

  /**
   * Simple template engine: replaces {{key}} with data[key].
   *
   * Every value is HTML-escaped by default (finding F-16). Only keys that by convention
   * carry pre-built markup (`rows`, `…Row`, `…Block`, `…Note`) are inserted as-is; the code
   * that builds those fragments escapes any user-supplied text inside them.
   */
  private renderTemplate(templateName: string, data: Record<string, any>): string {
    const templatePath = path.join(__dirname, 'templates', `${templateName}.html`);
    let content = fs.readFileSync(templatePath, 'utf8');

    Object.keys(data).forEach(key => {
      const regex = new RegExp(`{{${key}}}`, 'g');
      const value = String(data[key] ?? '');
      const html = RAW_HTML_KEY.test(key) ? value : this.escapeHtml(value);
      content = content.replace(regex, () => html);
    });

    return content;
  }

  async sendTimesheetReminder(user: any, weekLabel: string) {
    const html = this.renderTemplate('timesheet-reminder', {
      name: user.firstName || user.email,
      weekLabel,
      link: this.appUrl('/timesheets'),
    });
    return this.send(user.email, `Timesheet Reminder: ${weekLabel}`, html);
  }

  async sendTimesheetMissingRADigest(
    ra: { email: string; firstName: string | null; lastName: string | null },
    weekLabel: string,
    employees: { name: string; email: string; missingDates: string[] }[],
  ) {
    const raName = [ra.firstName, ra.lastName].filter(Boolean).join(' ').trim() || ra.email;
    const rows = employees.map((employee) => {
      const dates = employee.missingDates
        .map((date) => this.escapeHtml(formatDdMmmYyyy(date) || date))
        .join(', ');
      return `<tr><td>${this.escapeHtml(employee.name || employee.email)}</td><td>${this.escapeHtml(employee.email)}</td><td>${employee.missingDates.length}</td><td>${dates}</td></tr>`;
    }).join('');
    const html = this.renderTemplate('timesheet-missing-ra', {
      raName: raName,
      weekLabel: weekLabel,
      employeeCount: employees.length,
      missingDayCount: employees.reduce((count, employee) => count + employee.missingDates.length, 0),
      rows,
      link: this.appUrl('/timesheets/missing-entries'),
    });
    return this.send(ra.email, `Missing timesheet entries: ${weekLabel}`, html);
  }

  /** Weekly "nobody missed a timesheet" confirmation for an RA with no missing days. */
  async sendTimesheetAllClearRA(
    ra: { email: string; firstName: string | null; lastName: string | null },
    weekLabel: string,
    reporteeCount: number,
  ) {
    const raName = [ra.firstName, ra.lastName].filter(Boolean).join(' ').trim() || ra.email;
    const html = this.renderTemplate('timesheet-all-clear-ra', {
      raName: raName,
      weekLabel: weekLabel,
      reporteeCount,
    });
    return this.send(ra.email, `Timesheets complete: ${weekLabel}`, html);
  }

  async sendMonthlyTimesheetReview(
    ra: { email: string; firstName: string | null; lastName: string | null },
    details: MonthlyReviewEmail,
    messageId: string,
  ) {
    const raName = [ra.firstName, ra.lastName].filter(Boolean).join(' ').trim() || ra.email;
    const deadline = new Date(details.confirmationDeadline);
    const deadlineLabel = Number.isNaN(deadline.getTime())
      ? details.confirmationDeadline
      : new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Asia/Kolkata',
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(deadline) + ' IST';
    const rows = details.employees.map((employee) =>
      '<tr><td>' + this.escapeHtml(employee.employeeName || employee.employeeEmail) +
      '</td><td>' + this.escapeHtml(employee.employeeEmail) +
      '</td><td>' + employee.missingDates.length +
      '</td><td>' + this.monthlyTimesheetDateList(employee.missingDates) + '</td></tr>',
    ).join('') || '<tr><td colspan="4">No pending direct-report entries for this reporting window.</td></tr>';
    const html = this.renderTemplate('timesheet-monthly-ra-review', {
      raName: raName,
      period: details.period,
      periodLabel: details.periodLabel,
      periodStart: formatDdMmmYyyy(details.periodStart) || details.periodStart,
      periodEnd: formatDdMmmYyyy(details.periodEnd) || details.periodEnd,
      confirmationDeadline: deadlineLabel,
      employeeCount: details.employees.length,
      missingDayCount: details.employees.reduce((count, employee) => count + employee.missingDates.length, 0),
      rows,
      reviewUrl: details.reviewUrl,
    });
    return this.send(
      ra.email,
      'Timesheet review required: ' + details.periodLabel,
      html,
      undefined,
      { messageId },
    );
  }

  async sendMonthlyTimesheetHRReport(
    to: string,
    details: MonthlyHREmail,
    messageId: string,
    attachment?: { filename: string; content: Buffer; contentType?: string },
  ) {
    const sources: Record<string, string> = {
      CONFIRMED: 'Confirmed by RA',
      ADJUSTED: 'Adjusted by RA',
      AUTO_CONFIRMED: 'Automatically confirmed (no response)',
      EXCEPTION: 'Exception — manual review',
      MANUAL_REVIEW: 'Exception — manual review',
      PENDING: 'Awaiting RA response',
    };
    const rows = details.rows.map((row) => {
      const employee = this.escapeHtml(row.employeeName || row.employeeEmail) +
        '<br><span class="muted">' + this.escapeHtml(row.employeeEmail) +
        (row.employeeCode ? '<br>' + this.escapeHtml(row.employeeCode) : '') + '</span>';
      const proposed = row.originalDates.length + ' day(s)<br>' + this.monthlyTimesheetDateList(row.originalDates);
      const confirmed = row.confirmedDates.length + ' day(s)<br>' + this.monthlyTimesheetDateList(row.confirmedDates);
      const deduction = row.deductionDays === null
        ? 'Manual review / no automatic deduction'
        : this.escapeHtml(String(row.deductionDays));
      return '<tr><td>' + employee +
        '</td><td>' + this.escapeHtml(row.departmentName || '—') +
        '</td><td>' + this.escapeHtml(row.reportingAuthorityName || 'Unassigned') +
        '</td><td>' + proposed +
        '</td><td>' + confirmed +
        '</td><td>' + this.escapeHtml(sources[row.status] || row.status) +
        '</td><td>' + this.escapeHtml(row.reason || '—') +
        '</td><td>' + deduction + '</td></tr>';
    }).join('') || '<tr><td colspan="8">No noncompliance records for this reporting window.</td></tr>';
    const html = this.renderTemplate('timesheet-monthly-hr-report', {
      period: details.period,
      periodLabel: details.periodLabel,
      periodStart: formatDdMmmYyyy(details.periodStart) || details.periodStart,
      periodEnd: formatDdMmmYyyy(details.periodEnd) || details.periodEnd,
      employeeCount: details.rows.length,
      deductionDayCount: details.rows.reduce((count, row) => count + (row.deductionDays ?? 0), 0),
      manualReviewCount: details.rows.filter((row) => row.deductionDays === null).length,
      rows,
      reportUrl: details.reportUrl,
    });
    return this.send(
      to,
      'Monthly timesheet report for HR: ' + details.periodLabel,
      html,
      undefined,
      { messageId },
      attachment ? [attachment] : undefined,
    );
  }

  private monthlyTimesheetDateList(dates: string[]): string {
    return dates.length
      ? dates.map((date) => this.escapeHtml(formatDdMmmYyyy(date) || date)).join(', ')
      : 'None';
  }

  async sendSalaryReversalReview(
    ra: { email: string; firstName: string | null; lastName: string | null },
    details: SalaryReversalReviewEmail,
    messageId: string,
  ) {
    const raName = [ra.firstName, ra.lastName].filter(Boolean).join(' ').trim() || ra.email;
    const deadline = new Date(details.confirmationDeadline);
    const deadlineLabel = Number.isNaN(deadline.getTime())
      ? details.confirmationDeadline
      : new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Asia/Kolkata',
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(deadline) + ' IST';
    const rows = details.employees.map((employee) =>
      '<tr><td>' + this.escapeHtml(employee.employeeName || employee.employeeEmail) +
      (employee.employeeCode ? '<br><span class="muted">' + this.escapeHtml(employee.employeeCode) + '</span>' : '') +
      '</td><td>' + this.escapeHtml(employee.employeeEmail) +
      '</td><td>' + this.escapeHtml(employee.deductionPeriod) +
      '</td><td>' + this.monthlyTimesheetDateList(employee.deductedDates) + '</td></tr>',
    ).join('') || '<tr><td colspan="4">No eligible reversal records for this reporting window.</td></tr>';
    const html = this.renderTemplate('salary-reversal-ra-review', {
      raName: raName,
      period: details.period,
      periodLabel: details.periodLabel,
      confirmationDeadline: deadlineLabel,
      employeeCount: details.employees.length,
      rows,
      reviewUrl: details.reviewUrl,
    });
    return this.send(
      ra.email,
      'Salary reversal review required: ' + details.periodLabel,
      html,
      undefined,
      { messageId },
    );
  }

  async sendSalaryReversalHRReport(
    to: string,
    details: SalaryReversalHREmail,
    messageId: string,
    attachment?: { filename: string; content: Buffer; contentType?: string },
  ) {
    const rows = details.rows.map((row) => {
      const employee = this.escapeHtml(row.employeeName || row.employeeEmail) +
        '<br><span class="muted">' + this.escapeHtml(row.employeeEmail) +
        (row.employeeCode ? '<br>' + this.escapeHtml(row.employeeCode) : '') + '</span>';
      return '<tr><td>' + employee +
        '</td><td>' + this.escapeHtml(row.departmentName || '—') +
        '</td><td>' + this.escapeHtml(row.reportingAuthorityName || 'Unassigned') +
        '</td><td>' + this.escapeHtml(row.originalPeriod) +
        '</td><td>' + this.monthlyTimesheetDateList(row.confirmedDates) +
        '</td><td>' + this.monthlyTimesheetDateList(row.reversedDates) +
        '</td><td><strong>' + row.reversedDays + ' day(s)</strong></td>' +
        '<td>' + this.escapeHtml(row.reason || '—') + '</td></tr>';
    }).join('') || '<tr><td colspan="8">No approved salary reversals for this reporting window.</td></tr>';
    const html = this.renderTemplate('salary-reversal-hr-report', {
      period: details.period,
      periodLabel: details.periodLabel,
      employeeCount: details.totalEmployees,
      totalReversedDays: details.totalReversedDays,
      rows,
      reportUrl: details.reportUrl,
    });
    return this.send(
      to,
      'Consolidated salary reversal report for HR: ' + details.periodLabel,
      html,
      undefined,
      { messageId },
      attachment ? [attachment] : undefined,
    );
  }

  async sendApprovalPending(approver: any, entityType: string, entityId: string, requesterName: string) {
    const html = this.renderTemplate('approval-pending', {
      name: approver.firstName || approver.email,
      entityType,
      requesterName,
      link: `${this.configService.get('FRONTEND_URL')}/approvals/${entityId}`,
    });
    return this.send(approver.email, `Approval Pending: ${entityType}`, html);
  }

  async sendApprovalResult(requester: any, entityType: string, action: string, remarks: string) {
    const html = this.renderTemplate('approval-result', {
      name: requester.firstName || requester.email,
      entityType,
      action,
      remarks: remarks || 'No remarks provided.',
    });
    return this.send(requester.email, `Approval ${action}: ${entityType}`, html);
  }

  async sendContractExpiry(adminEmail: string, freelancerName: string, contractEnd: string, daysLeft: number) {
    const html = this.renderTemplate('contract-expiry', {
      freelancerName,
      contractEnd,
      daysLeft,
    });
    return this.send(adminEmail, `Contract Expiry Warning: ${freelancerName}`, html);
  }

  async sendPasswordReset(to: string, firstName: string, resetUrl: string) {
    const html = this.renderTemplate('password-reset', {
      firstName,
      resetUrl,
      expiryMinutes: 60,
    });
    return this.send(to, 'Reset your Newel Planner password', html);
  }

  async sendPasswordResetOtp(to: string, firstName: string, otp: string, expiryMinutes: number) {
    const html = this.renderTemplate('password-reset-otp', {
      firstName,
      otp,
      expiryMinutes,
    });
    return this.send(to, 'Your Newel Planner password reset code', html);
  }

  private attendanceUrl() {
    return `${this.configService.get('FRONTEND_URL')}/attendance`;
  }

  async sendCheckinMissingEmployee(
    to: string,
    name: string,
    date: string,
    shiftStart: string | null,
  ) {
    const html = this.renderTemplate('attendance-checkin-missing-employee', {
      name,
      date,
      shiftStart: shiftStart || 'N/A',
      appUrl: this.attendanceUrl(),
    });
    return this.send(to, `Missing check-in for ${date}`, html);
  }

  async sendCheckinMissingRA(
    to: string,
    raName: string,
    date: string,
    count: number,
    rowsHtml: string,
  ) {
    const html = this.renderTemplate('attendance-checkin-missing-ra', {
      raName,
      date,
      count,
      rows: rowsHtml,
      appUrl: this.attendanceUrl(),
    });
    return this.send(to, `Team missing check-ins on ${date}: ${count} employee(s)`, html);
  }

  async sendCheckinMissingHrDigest(
    to: string,
    date: string,
    count: number,
    rowsHtml: string,
  ) {
    const html = this.renderTemplate('attendance-checkin-missing-hr-digest', {
      date,
      count,
      rows: rowsHtml,
      appUrl: this.attendanceUrl(),
    });
    return this.send(to, `Missing check-ins on ${date}: ${count} employee(s)`, html);
  }

  async sendAssetAllocationConfirmation(
    to: string,
    data: {
      raName: string;
      monthLabel: string;
      assetCount: number;
      rowsHtml: string;
      reminderNote: string;
    },
    cc?: string | string[],
  ) {
    const html = this.renderTemplate('asset-allocation-confirmation', {
      raName: data.raName,
      monthLabel: data.monthLabel,
      count: data.assetCount,
      rows: data.rowsHtml,
      reminderNote: data.reminderNote,
      appUrl: `${this.configService.get('FRONTEND_URL')}/asset-confirmations`,
    });
    return this.send(
      to,
      `Action required: confirm your team's asset allocations (${data.monthLabel})`,
      html,
      cc,
    );
  }

  private appUrl(path: string) {
    // FRONTEND_URL doubles as the CORS allow-list, so it may hold several comma-separated origins.
    const base = String(this.configService.get('FRONTEND_URL') ?? '').split(',')[0].trim();
    return `${base.replace(/\/+$/, '')}${path}`;
  }

  /**
   * Deterministic Message-ID for an approval mail thread. Derived from the entity
   * id so a later decision mail can reference the original even if the value
   * returned by the transport was never captured.
   */
  threadMessageId(prefix: string, entityId: string) {
    return `<${prefix}-${entityId}@neweltechnologies.com>`;
  }

  regularizationMessageId(regularizationId: string) {
    return this.threadMessageId('attendance-reg', regularizationId);
  }

  leaveMessageId(leaveId: string) {
    return this.threadMessageId('leave', leaveId);
  }

  /** Subject shared by the leave request mail and its decision reply. */
  leaveSubject(employeeName: string, leaveTypeName: string, dateRange: string) {
    return `Leave request: ${employeeName} — ${leaveTypeName}, ${dateRange}`;
  }

  /** Subject shared by both mails — the decision reply prefixes it with "Re: ". */
  regularizationSubject(employeeName: string, dateLabel: string) {
    return `Regularization request: ${employeeName} — ${dateLabel}`;
  }

  /**
   * Request mail to the reporting authority. The employee is CC'd on purpose:
   * threading only groups a reply into a conversation the recipient already has,
   * so without this the decision mail would arrive standalone for them.
   */
  async sendRegularizationRequest(
    to: string,
    data: {
      regularizationId: string;
      approverName: string;
      employeeName: string;
      employeeCode?: string | null;
      department?: string | null;
      regularizationDate: string;
      missingSummary: string;
      reason: string;
      requestedIn: string;
      requestedOut: string;
      remarks?: string | null;
      submittedAt: string;
    },
    cc?: string | string[],
  ) {
    const html = this.renderTemplate('attendance-regularization-request', {
      approverName: data.approverName,
      employeeName: data.employeeName,
      employeeCodeSuffix: data.employeeCode ? ` (${data.employeeCode})` : '',
      department: data.department || '—',
      regularizationDate: data.regularizationDate,
      missingSummary: data.missingSummary,
      reason: data.reason,
      requestedIn: data.requestedIn,
      requestedOut: data.requestedOut,
      remarks: data.remarks || '—',
      submittedAt: data.submittedAt,
      link: this.appUrl('/attendance'),
    });

    return this.send(
      to,
      this.regularizationSubject(data.employeeName, data.regularizationDate),
      html,
      cc,
      { messageId: this.regularizationMessageId(data.regularizationId) },
    );
  }

  /** Decision mail back to the requester, threaded onto the request mail. */
  async sendRegularizationDecision(
    to: string,
    data: {
      approved: boolean;
      employeeName: string;
      approverName: string;
      regularizationDate: string;
      decidedAt: string;
      decisionRemarks?: string | null;
      reason: string;
      requestedIn: string;
      requestedOut: string;
      remarks?: string | null;
      /** Message-ID of the request mail; falls back to the deterministic form. */
      inReplyTo: string;
    },
    cc?: string | string[],
  ) {
    const outcome = data.approved ? 'Approved' : 'Rejected';

    const html = this.renderTemplate('attendance-regularization-decision', {
      outcome,
      verdictClass: data.approved ? 'approved' : 'rejected',
      employeeName: data.employeeName,
      approverName: data.approverName,
      regularizationDate: data.regularizationDate,
      decidedAt: data.decidedAt,
      decisionRemarksRow: data.decisionRemarks
        ? `<tr><td class="label">Approver remarks</td><td>${this.escapeHtml(data.decisionRemarks)}</td></tr>`
        : '',
      reason: data.reason,
      requestedIn: data.requestedIn,
      requestedOut: data.requestedOut,
      remarks: data.remarks || '—',
      outcomeNote: data.approved
        ? '<p>Your attendance record for this date has been updated accordingly.</p>'
        : '<p>Your attendance record is unchanged. Speak to your reporting authority if you need this reconsidered.</p>',
      link: this.appUrl('/attendance'),
    });

    return this.send(
      to,
      // Identical subject with an Re: prefix — Gmail uses the subject as a
      // secondary threading signal alongside the References header.
      `Re: ${this.regularizationSubject(data.employeeName, data.regularizationDate)}`,
      html,
      cc,
      { inReplyTo: data.inReplyTo, references: data.inReplyTo },
    );
  }

  /**
   * Leave request mail to the reporting authority. The requester is CC'd so the
   * decision reply threads in their mailbox too.
   */
  async sendLeaveRequest(
    to: string,
    data: {
      leaveId: string;
      approverName: string;
      employeeName: string;
      employeeCode?: string | null;
      department?: string | null;
      leaveTypeName: string;
      isPaid: boolean;
      dateRange: string;
      durationLabel: string;
      sandwichDays: number;
      reason?: string | null;
      balanceLabel: string;
      appliedAt: string;
    },
    cc?: string | string[],
  ) {
    const html = this.renderTemplate('leave-request', {
      approverName: data.approverName,
      employeeName: data.employeeName,
      employeeCodeSuffix: data.employeeCode ? ` (${data.employeeCode})` : '',
      department: data.department || '—',
      leaveTypeName: data.leaveTypeName,
      // The UI now shows only a "Paid Leave" label, but this mail goes to an
      // approver deciding a request — stating that Loss of Pay is paid would be a
      // factual error, so the real status is kept here.
      paidLabel: data.isPaid ? 'paid leave' : 'unpaid leave',
      dateRange: data.dateRange,
      durationLabel: data.durationLabel,
      sandwichRow: data.sandwichDays
        ? `<tr><td class="label">Sandwich days included</td><td>${this.escapeHtml(String(data.sandwichDays))}</td></tr>`
        : '',
      reason: data.reason || '—',
      balanceLabel: data.balanceLabel,
      appliedAt: data.appliedAt,
      link: this.appUrl('/leaves'),
    });

    return this.send(
      to,
      this.leaveSubject(data.employeeName, data.leaveTypeName, data.dateRange),
      html,
      cc,
      { messageId: this.leaveMessageId(data.leaveId) },
    );
  }

  /** Decision mail back to the requester, threaded onto the leave request mail. */
  async sendLeaveDecision(
    to: string,
    data: {
      approved: boolean;
      employeeName: string;
      approverName: string;
      /** Set when the decider was not the requester's reporting authority. */
      approverRole?: string | null;
      leaveTypeName: string;
      dateRange: string;
      durationLabel: string;
      decidedAt: string;
      decisionRemarks?: string | null;
      reason?: string | null;
      /** True when a paid-leave balance was returned on rejection. */
      balanceRefunded: boolean;
      inReplyTo: string;
    },
    cc?: string | string[],
  ) {
    const outcome = data.approved ? 'Approved' : 'Rejected';

    const html = this.renderTemplate('leave-decision', {
      outcome,
      verdictClass: data.approved ? 'approved' : 'rejected',
      employeeName: data.employeeName,
      approverName: data.approverName,
      approverRoleSuffix: data.approverRole ? ` (${data.approverRole})` : '',
      decidedAt: data.decidedAt,
      decisionRemarksRow: data.decisionRemarks
        ? `<tr><td class="label">Approver remarks</td><td>${this.escapeHtml(data.decisionRemarks)}</td></tr>`
        : '',
      leaveTypeName: data.leaveTypeName,
      dateRange: data.dateRange,
      durationLabel: data.durationLabel,
      reason: data.reason || '—',
      outcomeNote: data.approved
        ? 'Your leave is confirmed. Please ensure any handover is in place before you go.'
        : data.balanceRefunded
          ? 'Your leave balance for these days has been returned to you.'
          : 'Your leave balance is unchanged.',
      link: this.appUrl('/leaves'),
    });

    return this.send(
      to,
      `Re: ${this.leaveSubject(data.employeeName, data.leaveTypeName, data.dateRange)}`,
      html,
      cc,
      { inReplyTo: data.inReplyTo, references: data.inReplyTo },
    );
  }

  /** Cancellation mail to the reporting authority, CCing the employee. */
  async sendLeaveCancellation(
    to: string,
    data: {
      approverName: string;
      employeeName: string;
      employeeCode?: string | null;
      department?: string | null;
      leaveTypeName: string;
      dateRange: string;
      durationLabel: string;
      previousStatus: string;
      cancellationReason: string;
      originalReason?: string | null;
      cancelledAt: string;
      balanceRestored: boolean;
      inReplyTo?: string | null;
    },
    cc?: string | string[],
  ) {
    const html = this.renderTemplate('leave-cancellation', {
      approverName: data.approverName,
      employeeName: data.employeeName,
      employeeCodeSuffix: data.employeeCode ? ` (${data.employeeCode})` : '',
      department: data.department || '—',
      leaveTypeName: data.leaveTypeName,
      dateRange: data.dateRange,
      durationLabel: data.durationLabel,
      previousStatus: data.previousStatus,
      cancellationReason: data.cancellationReason,
      originalReasonRow: data.originalReason
        ? `<tr><td class="label">Original reason</td><td>${this.escapeHtml(data.originalReason)}</td></tr>`
        : '',
      cancelledAt: data.cancelledAt,
      balanceNote: data.balanceRestored
        ? 'The employee’s leave balance for these days has been automatically refunded/restored.'
        : 'No balance adjustments were required for this leave type.',
      link: this.appUrl('/leaves'),
    });

    const thread = data.inReplyTo
      ? { inReplyTo: data.inReplyTo, references: data.inReplyTo }
      : undefined;

    return this.send(
      to,
      `Cancelled: ${this.leaveSubject(data.employeeName, data.leaveTypeName, data.dateRange)}`,
      html,
      cc,
      thread,
    );
  }

  /** Mails the reporting authority that an employee has requested cancellation. */
  async sendLeaveCancelRequest(
    to: string,
    data: {
      approverName: string;
      employeeName: string;
      employeeCode?: string | null;
      department?: string | null;
      leaveTypeName: string;
      dateRange: string;
      durationLabel: string;
      cancelReason: string;
      originalReason?: string | null;
      requestedAt: string;
      inReplyTo?: string | null;
    },
    cc?: string | string[],
  ) {
    const html = this.renderTemplate('leave-cancel-request', {
      approverName: data.approverName,
      employeeName: data.employeeName,
      employeeCodeSuffix: data.employeeCode ? ` (${data.employeeCode})` : '',
      department: data.department || '—',
      leaveTypeName: data.leaveTypeName,
      dateRange: data.dateRange,
      durationLabel: data.durationLabel,
      cancelReason: data.cancelReason,
      originalReasonRow: data.originalReason
        ? `<tr><td class="label">Original reason</td><td>${this.escapeHtml(data.originalReason)}</td></tr>`
        : '',
      requestedAt: data.requestedAt,
      link: this.appUrl('/leaves'),
    });

    const thread = data.inReplyTo
      ? { inReplyTo: data.inReplyTo, references: data.inReplyTo }
      : undefined;

    return this.send(
      to,
      `Cancel Request: ${this.leaveSubject(data.employeeName, data.leaveTypeName, data.dateRange)}`,
      html,
      cc,
      thread,
    );
  }

  /** Mails the employee with the RA's decision on the cancellation request. */
  async sendLeaveCancelDecision(
    to: string,
    data: {
      accepted: boolean;
      employeeName: string;
      approverName: string;
      approverRole?: string | null;
      leaveTypeName: string;
      dateRange: string;
      durationLabel: string;
      decidedAt: string;
      decisionRemarks?: string | null;
      cancelReason?: string | null;
      balanceRestored: boolean;
      inReplyTo?: string | null;
    },
    cc?: string | string[],
  ) {
    const outcome = data.accepted ? 'Accepted' : 'Declined';

    const html = this.renderTemplate('leave-cancel-decision', {
      outcome,
      verdictClass: data.accepted ? 'accepted' : 'rejected',
      employeeName: data.employeeName,
      approverName: data.approverName,
      approverRoleSuffix: data.approverRole ? ` (${data.approverRole})` : '',
      decidedAt: data.decidedAt,
      decisionRemarksRow: data.decisionRemarks
        ? `<tr><td class="label">Approver remarks</td><td>${this.escapeHtml(data.decisionRemarks)}</td></tr>`
        : '',
      leaveTypeName: data.leaveTypeName,
      dateRange: data.dateRange,
      durationLabel: data.durationLabel,
      cancelReason: data.cancelReason || '—',
      outcomeNote: data.accepted
        ? data.balanceRestored
          ? 'Your leave cancellation has been accepted. Your leave balance has been restored.'
          : 'Your leave cancellation has been accepted.'
        : 'Your leave cancellation request was declined by your approver. The original leave remains active.',
      link: this.appUrl('/leaves'),
    });

    const thread = data.inReplyTo
      ? { inReplyTo: data.inReplyTo, references: data.inReplyTo }
      : undefined;

    return this.send(
      to,
      `Cancellation ${outcome}: ${this.leaveSubject(data.employeeName, data.leaveTypeName, data.dateRange)}`,
      html,
      cc,
      thread,
    );
  }

  /**
   * Builds (but does not send) the Todo List activity email. Returned rather
   * than sent so NotificationsService stays the single place that decides
   * whether a user wants email at all.
   */
  buildActivityEmail(data: {
    recipientName: string;
    headline: string;
    intro: string;
    activityName: string;
    window: string;
    creatorName: string;
    remarks?: string | null;
  }): { subject: string; html: string } {
    const html = this.renderTemplate('activity-notification', {
      name: data.recipientName,
      headline: data.headline,
      intro: data.intro,
      activityName: data.activityName,
      window: data.window,
      creatorName: data.creatorName,
      remarksBlock: data.remarks
        ? `<p><span class="label">Note:</span> ${this.escapeHtml(data.remarks)}</p>`
        : '',
      // FRONTEND_URL is configured with a trailing slash, so strip it rather
      // than emit a "//todo" link.
      link: `${String(this.configService.get('FRONTEND_URL') ?? '').replace(/\/+$/, '')}/todo`,
    });

    return { subject: `${data.headline}: ${data.activityName}`, html };
  }

  /**
   * Task assignment mail. `taskTitles` carries more than one entry only for a
   * bulk import, where a mail per row would flood the assignee's inbox — those
   * are collapsed into a single digest.
   */
  buildTaskAssignedEmail(data: {
    recipientName: string;
    taskTitles: string[];
    projectName: string;
    assignedBy: string;
    priority?: string | null;
    dueDate?: Date | string | null;
  }): { subject: string; html: string } {
    const count = data.taskTitles.length;
    const isDigest = count > 1;

    const headline = isDigest ? `${count} tasks assigned to you` : 'New task assigned';
    const intro = isDigest
      ? `${data.assignedBy} assigned you ${count} tasks.`
      : `${data.assignedBy} assigned you a task.`;

    const taskBlock = isDigest
      ? `<p><span class="label">Tasks:</span></p><ul>${data.taskTitles
          .map((t) => `<li>${this.escapeHtml(t)}</li>`)
          .join('')}</ul>`
      : `<p><span class="label">Task:</span> <strong>${this.escapeHtml(data.taskTitles[0] ?? '')}</strong></p>`;

    const due = data.dueDate ? new Date(data.dueDate) : null;
    const dueBlock = due && !isNaN(due.getTime())
      ? `<p><span class="label">Due:</span> ${due.toLocaleDateString('en-GB')}</p>`
      : '';

    const html = this.renderTemplate('task-assigned', {
      name: data.recipientName,
      headline,
      intro,
      taskBlock,
      projectName: data.projectName,
      assignedBy: data.assignedBy,
      priorityBlock: data.priority && !isDigest
        ? `<p><span class="label">Priority:</span> ${this.escapeHtml(data.priority)}</p>`
        : '',
      dueBlock,
      // FRONTEND_URL is configured with a trailing slash, so strip it rather
      // than emit a "//tasks" link.
      link: `${String(this.configService.get('FRONTEND_URL') ?? '').replace(/\/+$/, '')}/tasks`,
    });

    const subject = isDigest
      ? `${headline} — ${data.projectName}`
      : `${headline}: ${data.taskTitles[0] ?? ''}`;

    return { subject, html };
  }

  /** Task titles are user-authored and land in an outbound email. */
  private escapeHtml(value: string): string {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}

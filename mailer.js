import { Resend } from 'resend';
import dotenv from 'dotenv';
import { maintenance } from './services/maintenance.js';
dotenv.config();



export const sendTokenEmail = async (toEmail, fullName, bookingToken, idempotencyKey) => maintenance.track(async () => {
  // Explicit local test sink; cannot be enabled against a remote address or in production mode.
  if (process.env.TEST_MAIL_SINK) {
    const sink = new URL(process.env.TEST_MAIL_SINK);
    if (process.env.NODE_ENV !== 'test' || sink.hostname !== '127.0.0.1' || sink.protocol !== 'http:') throw new Error('Invalid test mail sink');
    const result = await fetch(sink, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ toEmail, fullName, bookingToken, idempotencyKey }), signal: AbortSignal.timeout(30000) });
    if (!result.ok) throw new Error('Test mail sink failed');
    return;
  }
  const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const resend = new Resend(process.env.RESEND_API_KEY);
  const { error } = await resend.emails.send({
    from: 'SNA Driving School - No Reply <noreply@snadriving.co.za>',
    to: toEmail,
    subject: 'Your SNA Driving School Booking Token',
    html: `
      <h2>Welcome to SNA Driving School, ${escapeHtml(fullName)}!</h2>
      <p>Your registration was successful. Here is your booking token:</p>
      <h1 style="color: #cc0000; letter-spacing: 4px;">${bookingToken}</h1>
      <p>Please keep this token safe — you will need it to access your bookings.</p>
      <p>If you have any questions, contact us at +27 (0) 079 248 1203.</p>
      <br/>
      <p>SNA Driving School</p>
    `,
  }, idempotencyKey ? { idempotencyKey } : undefined);
  if (error) throw new Error(error.message);
});

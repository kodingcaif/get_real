import nodemailer from 'nodemailer';

export async function sendCode(email, code) {
  if (!process.env.SMTP_URL) {
    if (process.env.NODE_ENV === 'production') throw new Error('SMTP_URL is not set');
    console.log(`\n  Verification code for ${email}: ${code}\n`);
    return;
  }
  await nodemailer.createTransport(process.env.SMTP_URL).sendMail({
    from: process.env.MAIL_FROM || 'Happening <no-reply@localhost>',
    to: email,
    subject: `${code} is your Happening code`,
    text: `Your verification code is ${code}. It expires in 10 minutes.`,
  });
}

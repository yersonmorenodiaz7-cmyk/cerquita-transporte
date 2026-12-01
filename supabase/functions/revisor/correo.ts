// Avisos por Gmail (contraseña de aplicación de Google guardada en los secretos de Supabase)
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
const env = (n: string) => (Deno.env.get(n) ?? "").trim();
export const hasMail = () => env("GMAIL_USER").length > 0 && env("GMAIL_APP_PASSWORD").length > 0;
export async function sendMail(subject: string, html: string): Promise<boolean> {
  if (!hasMail()) return false;
  const user = env("GMAIL_USER");
  const client = new SMTPClient({ connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: user, password: env("GMAIL_APP_PASSWORD").replace(/\s/g, "") } } });
  try {
    await client.send({ from: `CERQUITA Revisor <${user}>`, to: env("ALERT_EMAIL") || user, subject, html });
    return true;
  } finally { await client.close(); }
}
export const PANEL = "https://yersonmorenodiaz7-cmyk.github.io/cerquita-transporte/admin.html";

// Llamadas a Claude y ChatGPT. Las claves viven solo en los secretos de Supabase.
const env = (n: string) => (Deno.env.get(n) ?? "").trim();
export const hasClaude = () => env("ANTHROPIC_API_KEY").length > 0;
export const hasGPT = () => env("OPENAI_API_KEY").length > 0;

export async function claude(system: string, prompt: string, maxTokens = 4000): Promise<string> {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: env("ANTHROPIC_MODEL") || "claude-sonnet-5-5", max_tokens: maxTokens, system, messages: [{ role: "user", content: prompt }] }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error("Claude: " + (d?.error?.message ?? r.status));
  return (d.content ?? []).map((c: { text?: string }) => c.text ?? "").join("");
}

export async function gpt(system: string, prompt: string, maxTokens = 2000): Promise<string> {
  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + env("OPENAI_API_KEY"), "content-type": "application/json" },
    body: JSON.stringify({ model: env("OPENAI_MODEL") || "gpt-4.1-mini", max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error("ChatGPT: " + (d?.error?.message ?? r.status));
  return d.choices?.[0]?.message?.content ?? "";
}

// Usa Claude; si no está, ChatGPT
export async function ask(system: string, prompt: string, maxTokens = 3000): Promise<string> {
  if (hasClaude()) { try { return await claude(system, prompt, maxTokens); } catch (e) { if (!hasGPT()) throw e; } }
  return await gpt(system, prompt, maxTokens);
}

export function parseJSON<T = Record<string, unknown>>(t: string): T | null {
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)) as T; } catch { return null; }
}

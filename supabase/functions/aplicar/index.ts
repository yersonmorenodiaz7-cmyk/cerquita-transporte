// Aplica, rechaza o deshace un arreglo de CÓDIGO preparado por el revisor (GitHub).
// Solo supervisores o administradores con sesión (o el revisor con su llave interna).
import { createClient } from "npm:@supabase/supabase-js@2";
import { closePR, hasGitHub, mergePR, revertEdits, type Edit } from "./github.ts";

const H = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: H });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: H });
  const url = Deno.env.get("SUPABASE_URL")!;
  const sb = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const user = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data: lvl } = await user.rpc("my_staff_level");
  if ((lvl ?? 0) < 2) return json({ error: "Solo supervisores y administradores pueden autorizar arreglos" }, 403);
  const { data: { user: u } } = await user.auth.getUser();

  const { id, decision } = await req.json().catch(() => ({}));
  const { data: f } = await sb.from("findings").select("*").eq("id", id).maybeSingle();
  if (!f) return json({ error: "Hallazgo no encontrado" }, 404);
  if (f.fix_type !== "codigo") return json({ error: "Este hallazgo no es un arreglo de código" }, 400);
  if (!hasGitHub()) return json({ error: "Falta conectar GitHub (GITHUB_TOKEN) en los secretos de Supabase" }, 400);
  const upd = (row: Record<string, unknown>) => sb.from("findings").update({ ...row, updated_at: new Date().toISOString() }).eq("id", f.id);

  try {
    if (decision === "aprobar") {
      if (f.status !== "pendiente") return json({ error: "Este arreglo ya fue decidido" }, 400);
      const sha = await mergePR(f.pr_number, `Revisor: arreglo #${f.finding_no} autorizado por el administrador`);
      await upd({ status: "aplicado", merge_sha: sha, decided_by: u?.id ?? null, decided_at: new Date().toISOString(), applied_at: new Date().toISOString(), checks_after: 0, result: "Arreglo guardado en GitHub; llega a los celulares con la actualización automática" });
      await sb.from("audit_log").insert({ actor: u?.id ?? null, action: "ARREGLO", entity: "findings", entity_id: String(f.id), detail: { pr: f.pr_number } });
      return json({ ok: true });
    }
    if (decision === "rechazar") {
      if (f.status !== "pendiente") return json({ error: "Este arreglo ya fue decidido" }, 400);
      if (f.pr_number) await closePR(f.pr_number).catch(() => {});
      await upd({ status: "rechazado", decided_by: u?.id ?? null, decided_at: new Date().toISOString() });
      return json({ ok: true });
    }
    if (decision === "deshacer") {
      if (!["aplicado", "verificado", "fallo"].includes(f.status)) return json({ error: "No hay nada que deshacer" }, 400);
      await revertEdits("App.js", f.edits as Edit[], `Revisor: deshacer arreglo #${f.finding_no} (pedido por el administrador)`);
      await upd({ status: "deshecho", result: "Deshecho por el administrador" });
      await sb.from("audit_log").insert({ actor: u?.id ?? null, action: "DESHACER", entity: "findings", entity_id: String(f.id), detail: { pr: f.pr_number } });
      return json({ ok: true });
    }
    return json({ error: "Decisión no válida" }, 400);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
});

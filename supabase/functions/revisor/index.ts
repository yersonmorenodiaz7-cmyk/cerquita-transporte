// Revisor automático de CERQUITA: busca fallos, los explica con IA, prepara arreglos,
// avisa por Gmail y verifica los arreglos aplicados (si no funcionan, los deshace solo).
import { createClient } from "npm:@supabase/supabase-js@2";
import { ask, gpt, claude, hasClaude, hasGPT, parseJSON } from "./ia.ts";
import { applyEdits, createBranch, createPR, getFile, getPublicFile, hasGitHub, putFile, revertEdits, type Edit } from "./github.ts";
import { hasMail, PANEL, sendMail } from "./correo.ts";

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const IA_SERVICES = ["claude", "chatgpt", "gmail"];
const ACTIONS: Record<string, { action: string; simple: string }> = {
  viajes: { action: "cerrar_solicitudes_vencidas", simple: "Hay solicitudes de viaje que ya vencieron pero siguen abiertas. El arreglo las cierra y rechaza sus ofertas pendientes. Se puede deshacer." },
  recargas: { action: "revisar_recargas_wompi", simple: "Hay recargas de conductores pendientes hace más de una hora. El arreglo consulta cada una en Wompi y acredita solo las que Wompi confirma como pagadas." },
};
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: ok } = await sb.rpc("health_key_ok", { p_key: req.headers.get("x-health-key") ?? "" });
  if (!ok) return json({ error: "No autorizado" }, 403);

  const log: string[] = [];
  const nuevos: { no: number; title: string; simple: string }[] = [];
  const eventos: string[] = [];
  const now = Date.now();

  const [{ data: hs }, { data: errs }, { data: fs }] = await Promise.all([
    sb.from("health_status").select("*"),
    sb.from("app_errors").select("*").eq("status", "new").order("last_seen", { ascending: false }).limit(10),
    sb.from("findings").select("*"),
  ]);
  const F = new Map((fs ?? []).map((f) => [f.source_key, f]));
  const H = new Map((hs ?? []).map((h) => [h.service, h]));
  const badHealth = (hs ?? []).filter((h) => h.status !== "ok" && !IA_SERVICES.includes(h.service));

  // Presupuesto de IA para código: máximo 3 análisis por día
  const today = new Date(now - 5 * 3600e3).toISOString().slice(0, 10);
  let codeBudget = 3 - (fs ?? []).filter((f) => f.kind === "codigo" && f.diagnosis && String(f.updated_at).slice(0, 10) >= today).length;

  const upsertFinding = async (key: string, row: Record<string, unknown>) => {
    const ex = F.get(key);
    if (ex) {
      const { data } = await sb.from("findings").update({ ...row, status: "pendiente", occurrences: (ex.occurrences ?? 1) + 1, decided_by: null, decided_at: null, applied_at: null, verified_at: null, checks_after: 0, result: null, updated_at: new Date().toISOString() }).eq("id", ex.id).select("finding_no").single();
      return data?.finding_no;
    }
    const { data } = await sb.from("findings").insert({ source_key: key, ...row }).select("finding_no").single();
    return data?.finding_no;
  };
  const skip = (key: string) => {
    const ex = F.get(key);
    if (!ex) return false;
    if (["pendiente", "aplicado", "fallo"].includes(ex.status)) return true;
    const age = now - new Date(ex.updated_at).getTime();
    if (ex.status === "rechazado") return age < 7 * 864e5;
    if (ex.status === "deshecho") return age < 3 * 864e5;
    return age < 6 * 3600e3;
  };

  // 1. Problemas de servicios y datos
  for (const h of badHealth) {
    const key = "health:" + h.service;
    if (skip(key)) { const ex = F.get(key); if (ex?.status === "pendiente") await sb.from("findings").update({ title: `${h.label}: ${h.detail}`, updated_at: new Date().toISOString() }).eq("id", ex.id); continue; }
    const act = ACTIONS[h.service];
    let simple = act?.simple ?? `El revisor detectó un problema en «${h.label}»: ${h.detail}.`;
    let diagnosis: string | null = null;
    if ((hasClaude() || hasGPT()) && !act) {
      try {
        diagnosis = await ask("Eres el asistente técnico de CERQUITA, una app de transporte en Colombia (Expo + Supabase). El dueño NO es programador: explica en español sencillo, sin tecnicismos, máximo 5 líneas.",
          `El monitor reporta: servicio «${h.label}», estado ${h.status}, detalle: ${h.detail}. Explica qué significa, a quién afecta y qué debe hacer el dueño paso a paso (si debe esperar, revisar una cuenta o pagar algo, dilo).`, 600);
      } catch (e) { log.push("IA: " + (e as Error).message); }
    }
    const no = await upsertFinding(key, { kind: act ? "datos" : "servicio", title: `${h.label}: ${h.detail}`, simple, diagnosis, review: null, fix_type: act ? "accion" : "manual", action_key: act?.action ?? null, pr_number: null, pr_url: null, edits: null, undo_data: null });
    nuevos.push({ no, title: `${h.label}: ${h.detail}`, simple: diagnosis ?? simple });
  }

  // 2. Errores de la app (código)
  let appJs: string | null = null;
  for (const e of errs ?? []) {
    const key = "error:" + e.fingerprint;
    if (skip(key)) continue;
    const row: Record<string, unknown> = { kind: "codigo", title: "Error en la app: " + String(e.message).slice(0, 140), simple: `La app mostró este error ${e.count} vez/veces a ${e.users} persona(s) (${e.platform ?? ""} ${e.os_version ?? ""}, app ${e.app_version ?? "—"}).`, diagnosis: null, review: null, fix_type: "manual", action_key: null, pr_number: null, pr_url: null, edits: null, undo_data: null };
    if ((hasClaude() || hasGPT()) && codeBudget > 0) {
      codeBudget--;
      try {
        appJs ??= await getPublicFile("App.js");
        const sys = "Eres un programador experto en React Native/Expo revisando la app CERQUITA. Respondes SOLO con un objeto JSON válido.";
        const prompt = `Error reportado por celulares:\nMensaje: ${e.message}\nPantalla: ${e.screen ?? "—"}\nStack (puede estar minificado):\n${String(e.stack ?? "").slice(0, 1500)}\n\nCódigo completo de App.js:\n<<<\n${appJs}\n>>>\n\nResponde este JSON:\n{"explicacion_simple":"qué pasa, en español sencillo para alguien que no programa (máx 4 líneas)","causa":"causa técnica","arreglo_posible":true|false,"edits":[{"buscar":"texto EXACTO que aparece UNA sola vez en App.js","reemplazar":"texto nuevo"}],"riesgo":"bajo|medio|alto","explicacion_arreglo":"qué cambia el arreglo, en español sencillo"}\nReglas: cambios mínimos; no cambies nada que no esté relacionado con el error; si no estás seguro, arreglo_posible=false y edits=[].`;
        const a = parseJSON<{ explicacion_simple?: string; causa?: string; arreglo_posible?: boolean; edits?: Edit[]; riesgo?: string; explicacion_arreglo?: string }>(await (hasClaude() ? claude(sys, prompt, 6000) : gpt(sys, prompt, 4000)));
        if (a) {
          row.simple = (a.explicacion_simple ?? row.simple) as string;
          row.diagnosis = `Causa: ${a.causa ?? "—"}\nArreglo propuesto: ${a.explicacion_arreglo ?? "—"} (riesgo ${a.riesgo ?? "—"})`;
          const edits = (a.edits ?? []).filter((x) => x?.buscar && typeof x.reemplazar === "string");
          const fixed = a.arreglo_posible && edits.length ? applyEdits(appJs, edits) : null;
          if (fixed) {
            let approved = true;
            if (hasClaude() && hasGPT()) {
              const rv = parseJSON<{ aprobado?: boolean; comentario?: string }>(await gpt("Eres un revisor de código muy cuidadoso. Respondes SOLO JSON.",
                `Error: ${e.message}\nArreglo propuesto (buscar → reemplazar):\n${JSON.stringify(edits, null, 1).slice(0, 6000)}\n¿Corrige el error sin dañar otras funciones de la app? Responde {"aprobado":true|false,"comentario":"en español sencillo, máx 3 líneas"}`, 500));
              approved = rv?.aprobado !== false;
              row.review = `Segunda opinión (ChatGPT): ${rv?.aprobado === false ? "NO aprueba" : "aprueba"}. ${rv?.comentario ?? ""}`;
            }
            if (approved && hasGitHub() && (a.riesgo ?? "medio") !== "alto") {
              const { data: cnt } = await sb.from("findings").select("finding_no").order("finding_no", { ascending: false }).limit(1);
              const branch = `revisor/arreglo-${Date.now().toString(36)}`;
              await createBranch(branch);
              const f = await getFile("App.js", branch);
              await putFile("App.js", fixed, `Revisor: arreglo para «${String(e.message).slice(0, 60)}»`, branch, f.sha);
              const pr = await createPR(branch, `Revisor automático: ${String(e.message).slice(0, 70)}`, `Arreglo preparado por el revisor automático (Claude${hasGPT() ? " + revisión de ChatGPT" : ""}).\n\n${row.diagnosis}\n\n${row.review ?? ""}\n\nNo se aplica hasta que el administrador lo autorice en el panel.`);
              Object.assign(row, { fix_type: "codigo", edits, pr_number: pr.number, pr_url: pr.url });
              log.push("PR " + pr.number + " " + (cnt?.[0]?.finding_no ?? ""));
            }
          }
        }
      } catch (er) { log.push("Código: " + (er as Error).message); }
    }
    const no = await upsertFinding(key, row);
    nuevos.push({ no, title: row.title as string, simple: row.simple as string });
  }

  // 3. Lo que se resolvió solo
  for (const f of fs ?? []) {
    if (f.status === "pendiente" && f.source_key.startsWith("health:") && H.get(f.source_key.slice(7))?.status === "ok") {
      await sb.from("findings").update({ status: "resuelto_solo", result: "El problema desapareció sin intervenir", updated_at: new Date().toISOString() }).eq("id", f.id);
    }
  }

  // 4. Verificar arreglos aplicados (y deshacer solos los que no funcionaron)
  for (const f of (fs ?? []).filter((x) => x.status === "aplicado")) {
    const applied = new Date(f.applied_at).getTime();
    if (f.fix_type === "accion") {
      const h = H.get(f.source_key.slice(7));
      if (!h || h.status === "ok") { await sb.from("findings").update({ status: "verificado", verified_at: new Date().toISOString(), result: (f.result ?? "") + " · Verificado: el problema desapareció", updated_at: new Date().toISOString() }).eq("id", f.id); eventos.push(`✅ Arreglo #${f.finding_no} verificado: ${f.title}`); continue; }
      const checks = (f.checks_after ?? 0) + 1;
      if (checks >= 2) {
        if (f.undo_data) { await sb.rpc("revisor_auto_undo", { p_id: f.id }); eventos.push(`↩️ Arreglo #${f.finding_no} no funcionó y se deshizo automáticamente: ${f.title}`); }
        else { await sb.from("findings").update({ status: "fallo", result: "El problema sigue después del arreglo", updated_at: new Date().toISOString() }).eq("id", f.id); eventos.push(`⚠️ Arreglo #${f.finding_no} no resolvió el problema: ${f.title}`); }
      } else await sb.from("findings").update({ checks_after: checks }).eq("id", f.id);
    } else if (f.fix_type === "codigo") {
      const fp = f.source_key.slice(6);
      const { data: er } = await sb.from("app_errors").select("last_seen").eq("fingerprint", fp).maybeSingle();
      const again = er && new Date(er.last_seen).getTime() > applied + 3 * 3600e3;
      if (again && f.edits && hasGitHub()) {
        try {
          await revertEdits("App.js", f.edits as Edit[], `Revisor: deshacer arreglo #${f.finding_no} (el error siguió)`);
          await sb.from("findings").update({ status: "deshecho", result: "El error siguió apareciendo después del arreglo; se deshizo automáticamente", updated_at: new Date().toISOString() }).eq("id", f.id);
          eventos.push(`↩️ Arreglo de código #${f.finding_no} deshecho automáticamente (el error siguió): ${f.title}`);
        } catch (x) {
          await sb.from("findings").update({ status: "fallo", result: "El error siguió y no se pudo deshacer solo: " + (x as Error).message, updated_at: new Date().toISOString() }).eq("id", f.id);
          eventos.push(`⚠️ Arreglo #${f.finding_no}: el error siguió y hay que deshacerlo desde el panel`);
        }
      } else if (now - applied > 72 * 3600e3) {
        await sb.from("findings").update({ status: "verificado", verified_at: new Date().toISOString(), result: "Verificado: el error no volvió en 3 días", updated_at: new Date().toISOString() }).eq("id", f.id);
        eventos.push(`✅ Arreglo de código #${f.finding_no} verificado: ${f.title}`);
      }
    }
  }

  // 5. Aviso por Gmail
  let mailed = false;
  if ((nuevos.length || eventos.length) && hasMail()) {
    const html = `<div style="font-family:Arial,sans-serif;max-width:600px">
      <h2 style="color:#0a4fe0">📍 CERQUITA · Revisor automático</h2>
      ${nuevos.length ? `<h3>Se encontraron ${nuevos.length} problema(s)</h3>${nuevos.map((n) => `<div style="border:1px solid #e1e6eb;border-radius:10px;padding:10px;margin:8px 0"><b>#${n.no} · ${esc(n.title)}</b><p style="margin:6px 0;color:#333">${esc(String(n.simple)).replace(/\n/g, "<br>")}</p></div>`).join("")}` : ""}
      ${eventos.length ? `<h3>Novedades de arreglos</h3><ul>${eventos.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
      <p><a href="${PANEL}" style="background:#12a150;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Abrir el panel → Salud del sistema</a></p>
      <p style="color:#777;font-size:12px">Nada se arregla sin tu autorización. Este correo lo envía el revisor automático de CERQUITA.</p></div>`;
    try { mailed = await sendMail(`CERQUITA: ${nuevos.length ? nuevos.length + " problema(s) encontrado(s)" : "novedades de arreglos"}`, html); }
    catch (e) { log.push("Gmail: " + (e as Error).message); }
    if (mailed && nuevos.length) await sb.from("findings").update({ emailed_at: new Date().toISOString() }).in("finding_no", nuevos.map((n) => n.no));
  }

  return json({ nuevos: nuevos.length, eventos, correo: mailed, log });
});

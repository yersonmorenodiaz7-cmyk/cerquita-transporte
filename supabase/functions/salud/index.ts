// Revisión de salud de CERQUITA. La activan la revisión programada (cada 15 min) o el panel ("Revisar ahora").
// Nunca muestra claves: solo dice si cada servicio responde bien.
import { createClient } from "npm:@supabase/supabase-js@2";

type R = { service: string; label: string; status: "ok" | "warn" | "down"; detail: string; ms?: number };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const timed = async (url: string, init: RequestInit = {}) => {
  const t = Date.now();
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 10000);
  try { const r = await fetch(url, { ...init, signal: ctl.signal }); return { r, ms: Date.now() - t }; }
  finally { clearTimeout(to); }
};

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const key = req.headers.get("x-health-key") ?? "";
  const { data: ok } = await sb.rpc("health_key_ok", { p_key: key });
  if (!ok) return json({ error: "No autorizado" }, 403);
  let manual = false; try { manual = !!(await req.json())?.manual; } catch { /* sin cuerpo */ }

  const out: R[] = [];
  const add = (r: R) => out.push(r);
  const safe = async (service: string, label: string, fn: () => Promise<R>) => {
    try { add(await fn()); } catch (e) { add({ service, label, status: "down", detail: "No respondió: " + String((e as Error)?.message ?? e).slice(0, 120) }); }
  };

  // 1. Base de datos y datos internos
  let st: Record<string, number> = {};
  await safe("supabase", "Supabase (base de datos)", async () => {
    const t = Date.now(); const { data, error } = await sb.rpc("health_db_stats"); const ms = Date.now() - t;
    if (error) return { service: "supabase", label: "Supabase (base de datos)", status: "down", detail: "Error: " + error.message, ms };
    st = data ?? {};
    return { service: "supabase", label: "Supabase (base de datos)", status: ms > 3000 ? "warn" : "ok", detail: ms > 3000 ? `Lenta (${ms} ms)` : `Responde en ${ms} ms`, ms };
  });
  if (Object.keys(st).length) {
    const vt = st.viajes_trabados ?? 0, rp = st.recargas_pendientes ?? 0, cf = st.cron_fallos_24h ?? 0;
    add({ service: "viajes", label: "Solicitudes de viaje", status: vt > 0 ? "warn" : "ok", detail: vt > 0 ? `${vt} solicitudes vencidas sin cerrar` : `${st.viajes_ultima_hora ?? 0} viajes en la última hora · ${st.conductores_en_linea ?? 0} conductores en línea` });
    add({ service: "recargas", label: "Recargas de conductores", status: rp > 0 ? "warn" : "ok", detail: rp > 0 ? `${rp} recargas pendientes hace más de 1 hora` : "Sin recargas atascadas" });
    add({ service: "tareas", label: "Tareas automáticas", status: cf > 0 ? "warn" : "ok", detail: cf > 0 ? `${cf} tareas fallaron en 24 h` : "Todas las tareas programadas funcionan" });
    const en = st.errores_nuevos ?? 0;
    add({ service: "errores", label: "Errores de la app", status: en > 0 ? "warn" : "ok", detail: en > 0 ? `${en} errores nuevos por revisar` : "Sin errores nuevos" });
    add({ service: "push", label: "Notificaciones", status: (st.celulares_con_avisos ?? 0) === 0 ? "warn" : "ok", detail: `${st.celulares_con_avisos ?? 0} celulares registrados · ${st.avisos_24h ?? 0} avisos en 24 h` });
    const rv = st.reclamos_por_vencer ?? 0, sr = st.soporte_sin_responder ?? 0;
    add({ service: "atencion", label: "Reclamos y soporte", status: rv + sr > 0 ? "warn" : "ok", detail: rv + sr > 0 ? `${rv} reclamos por vencer · ${sr} conversaciones sin responder (+24 h)` : "Todo al día" });
  }

  // 2. Wompi (recargas)
  await safe("wompi", "Wompi (recargas)", async () => {
    const pub = (Deno.env.get("WOMPI_PUBLIC_KEY") ?? "").trim();
    if (!pub) return { service: "wompi", label: "Wompi (recargas)", status: "warn", detail: "Falta la clave pública de Wompi" };
    const base = pub.startsWith("pub_test") ? "https://sandbox.wompi.co/v1" : "https://production.wompi.co/v1";
    const { r, ms } = await timed(`${base}/merchants/${pub}`);
    return { service: "wompi", label: "Wompi (recargas)", status: r.ok ? "ok" : "down", detail: r.ok ? `Funcionando (${ms} ms)` : `Wompi respondió ${r.status}`, ms };
  });

  // 3. Google Maps / rutas (cada 6 horas o al revisar a mano, para no gastar)
  const h = new Date();
  if (manual || (h.getUTCHours() % 6 === 0 && h.getUTCMinutes() < 15)) {
    await safe("maps", "Google Maps (rutas)", async () => {
      const k = (Deno.env.get("GOOGLE_DIRECTIONS_KEY") ?? "").trim();
      if (!k) return { service: "maps", label: "Google Maps (rutas)", status: "warn", detail: "Falta la llave de rutas (las rutas funcionan sin tráfico)" };
      const { r, ms } = await timed("https://routes.googleapis.com/directions/v2:computeRoutes", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Goog-Api-Key": k, "X-Goog-FieldMask": "routes.distanceMeters" },
        body: JSON.stringify({ origin: { location: { latLng: { latitude: 6.3373, longitude: -75.5579 } } }, destination: { location: { latLng: { latitude: 6.2518, longitude: -75.5636 } } }, travelMode: "DRIVE" }),
      });
      const mapErr = st.errores_mapa_24h ?? 0;
      if (!r.ok) return { service: "maps", label: "Google Maps (rutas)", status: "down", detail: `Google respondió ${r.status}`, ms };
      return { service: "maps", label: "Google Maps (rutas)", status: mapErr > 0 ? "warn" : "ok", detail: mapErr > 0 ? `Rutas OK, pero ${mapErr} errores de mapa en celulares (24 h)` : `Rutas funcionando (${ms} ms)`, ms };
    });
  }

  // 4. Panel web
  await safe("panel", "Panel administrador (web)", async () => {
    const { r, ms } = await timed("https://yersonmorenodiaz7-cmyk.github.io/cerquita-transporte/admin.html", { method: "HEAD" });
    return { service: "panel", label: "Panel administrador (web)", status: r.ok ? "ok" : "down", detail: r.ok ? `Publicado (${ms} ms)` : `Respondió ${r.status}`, ms };
  });

  // 5. GitHub (si hay token guardado, comprueba que sirva para guardar correcciones)
  await safe("github", "GitHub (código)", async () => {
    const tk = (Deno.env.get("GITHUB_TOKEN") ?? "").trim();
    const repo = "https://api.github.com/repos/yersonmorenodiaz7-cmyk/cerquita-transporte";
    const { r, ms } = await timed(`${repo}/commits?per_page=1`, { headers: { "User-Agent": "cerquita-salud" } });
    if (!r.ok) return { service: "github", label: "GitHub (código)", status: "warn", detail: `GitHub respondió ${r.status}`, ms };
    const c = (await r.json())?.[0];
    const d = c?.commit?.committer?.date ? new Date(c.commit.committer.date).toLocaleString("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" }) : "—";
    if (!tk) return { service: "github", label: "GitHub (código)", status: "ok", detail: `Último cambio: ${d} · Falta el token para guardar correcciones`, ms };
    const t2 = await timed(`${repo}/pulls?per_page=1`, { headers: { "User-Agent": "cerquita-salud", Authorization: `Bearer ${tk}`, Accept: "application/vnd.github+json" } });
    if (t2.r.status === 401) return { service: "github", label: "GitHub (código)", status: "warn", detail: "El token de GitHub no sirve (vencido o mal pegado). Mira «Claves y vencimientos»", ms };
    if (t2.r.status === 403 || t2.r.status === 404) return { service: "github", label: "GitHub (código)", status: "warn", detail: "El token de GitHub no tiene permiso sobre el repositorio (revisa Contents y Pull requests)", ms };
    return { service: "github", label: "GitHub (código)", status: t2.r.ok ? "ok" : "warn", detail: t2.r.ok ? `Token de GitHub válido · último cambio: ${d}` : `Token: GitHub respondió ${t2.r.status}`, ms };
  });

  // 6. Cerquita Domicilios (cupones cruzados)
  await safe("domicilios", "Cerquita Domicilios (cupones)", async () => {
    const { r, ms } = await timed("https://rlaxqsuxemawtiizvicq.supabase.co/functions/v1/promos-cruzadas?para=passengers");
    return { service: "domicilios", label: "Cerquita Domicilios (cupones)", status: r.ok ? "ok" : "warn", detail: r.ok ? `Conectado (${ms} ms)` : `Respondió ${r.status}`, ms };
  });

  // 7. Inteligencia artificial y correo (se conectan en el paso 2)
  const has = (n: string) => (Deno.env.get(n) ?? "").trim().length > 0;
  add({ service: "claude", label: "Claude (IA)", status: has("ANTHROPIC_API_KEY") ? "ok" : "warn", detail: has("ANTHROPIC_API_KEY") ? "Clave guardada" : "Falta conectar la clave" });
  add({ service: "chatgpt", label: "ChatGPT (IA)", status: has("OPENAI_API_KEY") ? "ok" : "warn", detail: has("OPENAI_API_KEY") ? "Clave guardada" : "Falta conectar la clave" });
  add({ service: "gmail", label: "Avisos por Gmail", status: has("GMAIL_APP_PASSWORD") ? "ok" : "warn", detail: has("GMAIL_APP_PASSWORD") ? "Listo para enviar avisos" : "Falta conectar Gmail" });

  // Guardar
  const { data: prev } = await sb.from("health_status").select("service,status,changed_at");
  const pm = new Map((prev ?? []).map((p) => [p.service, p]));
  const now = new Date().toISOString();
  const rows = out.map((x) => ({ ...x, ms: x.ms ?? null, checked_at: now, changed_at: pm.get(x.service)?.status === x.status ? pm.get(x.service)!.changed_at : now }));
  await sb.from("health_status").upsert(rows);
  const overall = out.some((x) => x.status === "down") ? "down" : out.some((x) => x.status === "warn" && !["claude", "chatgpt", "gmail"].includes(x.service)) ? "warn" : "ok";
  await sb.from("health_runs").insert({ overall, results: out, manual });
  return json({ overall, results: out });
});

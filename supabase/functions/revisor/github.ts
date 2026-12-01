// GitHub: crear la corrección en una rama aparte, unirla al autorizar y deshacerla si falla.
import { decodeBase64, encodeBase64 } from "jsr:@std/encoding@1/base64";
export const REPO = "yersonmorenodiaz7-cmyk/cerquita-transporte";
const tok = () => (Deno.env.get("GITHUB_TOKEN") ?? "").trim();
export const hasGitHub = () => tok().length > 0;
const api = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...init,
    headers: { Authorization: "Bearer " + tok(), Accept: "application/vnd.github+json", "User-Agent": "cerquita-revisor", "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const d = r.status === 204 ? {} : await r.json();
  if (!r.ok) throw new Error("GitHub " + r.status + ": " + (d?.message ?? ""));
  return d;
};
export async function getFile(path: string, ref = "main") {
  const d = await api(`/contents/${path}?ref=${ref}`);
  return { text: new TextDecoder().decode(decodeBase64(String(d.content).replace(/\n/g, ""))), sha: d.sha as string };
}
export async function getPublicFile(path: string) {
  if (hasGitHub()) return (await getFile(path)).text;
  const r = await fetch(`https://raw.githubusercontent.com/${REPO}/main/${path}`);
  if (!r.ok) throw new Error("No se pudo leer " + path);
  return await r.text();
}
export async function putFile(path: string, text: string, message: string, branch: string, sha: string) {
  return await api(`/contents/${path}`, { method: "PUT", body: JSON.stringify({ message, content: encodeBase64(new TextEncoder().encode(text)), branch, sha }) });
}
export async function createBranch(name: string) {
  const main = await api(`/git/ref/heads/main`);
  await api(`/git/refs`, { method: "POST", body: JSON.stringify({ ref: `refs/heads/${name}`, sha: main.object.sha }) });
}
export async function createPR(head: string, title: string, body: string) {
  const d = await api(`/pulls`, { method: "POST", body: JSON.stringify({ title, head, base: "main", body }) });
  return { number: d.number as number, url: d.html_url as string };
}
export async function mergePR(n: number, title: string) {
  const d = await api(`/pulls/${n}/merge`, { method: "PUT", body: JSON.stringify({ merge_method: "squash", commit_title: title }) });
  return d.sha as string;
}
export async function closePR(n: number) {
  await api(`/pulls/${n}`, { method: "PATCH", body: JSON.stringify({ state: "closed" }) });
}
export type Edit = { buscar: string; reemplazar: string };
export function applyEdits(text: string, edits: Edit[]): string | null {
  let out = text;
  for (const e of edits) {
    if (!e.buscar || out.split(e.buscar).length !== 2) return null;
    out = out.replace(e.buscar, () => e.reemplazar);
  }
  return out;
}
// Deshacer: aplica las ediciones al revés directamente en main
export async function revertEdits(path: string, edits: Edit[], message: string) {
  const f = await getFile(path);
  const inv = edits.slice().reverse().map((e) => ({ buscar: e.reemplazar, reemplazar: e.buscar }));
  const next = applyEdits(f.text, inv);
  if (next === null) throw new Error("El código cambió después del arreglo; hay que deshacerlo a mano.");
  await putFile(path, next, message, "main", f.sha);
}

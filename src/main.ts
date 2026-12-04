// Shielder UI. All logic lives in core.ts; this file only draws and wires buttons.
// Rule: "Sign and send" is enabled only by a successful simulation of the exact transaction,
// and any change to the form, or 60 s passing, disables it again.
import { getTransactionDecoder, getTransactionEncoder, type Transaction } from "@solana/kit";
import * as C from "./core";
import * as W from "./wallet";
import * as D from "./derivations";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const sj = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));
const short = (a: string) => (a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);
const explorer = (sig: string) => `https://orbmarkets.io/tx/${sig}?cluster=${C.CLUSTER}`;

let client: any, conn: W.Connected | null = null, ctx: C.Ctx | null = null;
let hold: C.Holding[] = [], pubSol = 0n, registered: boolean | null = null;
let pending: { built: C.Built; at: number } | null = null;
let busy = false;

function errText(e: any): string {
  let s = String(e?.message ?? e) + " " + sj(e?.code ?? ""); for (let c = e?.cause, d = 0; c && d < 6; c = c.cause, d++) s += " " + String(c.code ?? c.message);
  if (/CLIENT_PROVER_TEE_ATTESTATION/.test(s)) return "The Helius prover could not be verified (attestation check failed). Nothing was sent; try again in a minute.";
  if (/WALLET_INSUFFICIENT_BALANCE/.test(s)) return "No spendable note covers this amount right now. A recent note may not be indexed yet: wait a few seconds and press Refresh.";
  if (/rejected|denied|cancel/i.test(s)) return "Cancelled in the wallet. Nothing was sent.";
  if (/401|HELIUS_API_KEY/.test(s)) return "The server has no Helius key configured (HELIUS_API_KEY).";
  const causes: string[] = []; for (let c = e?.cause, d = 0; c && d < 6; c = c.cause, d++) causes.push(String(c.code ?? c.name ?? c.message));
  return String(e?.message ?? e) + (causes.length ? ` (${causes.join(" < ")})` : "");
}
const say = (html: string) => { $("#out").innerHTML = html; };

async function init() {
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  client = await C.makeClient(`${location.origin}/rpc`, {
    indexerUrl: `${location.origin}/rpc/v1/spr`, proverUrl: `${location.origin}/rpc/v1/spr`, ...(local ? { allowInsecureHttp: true } : {}),
  });
  W.discover();
  setTimeout(draw, 400);
  setTimeout(() => { if (!conn) draw(); }, 1500); // late-registering wallets
}

function draw() {
  if (!conn || !ctx) return drawConnect();
  $("#app").innerHTML = `
  <div class="card"><div class="row sp"><div><b>Wallet</b> <code title="${esc(conn.account.address)}">${esc(conn.account.address)}</code></div>
    <div><button id="refresh">Refresh</button> <button id="disc">Disconnect</button></div></div>
    <div>public <span class="n">${C.fmt(pubSol, 9)}</span> SOL</div>
    <div id="reg" class="mut"></div></div>
  <div class="card"><div class="row sp"><div><b>Shielded balances</b> <span class="mut">(decrypted in this tab; only this key's notes are fetched, by view tag)</span></div>
    <div><label>key source</label><select id="src">${D.DERIVATIONS.map((d) => `<option value="${d.id}"${d.id === ctx!.source ? " selected" : ""}>${esc(d.label)}</option>`).join("")}</select></div></div>
    <div class="mut">${esc(D.derivation(ctx.source).note)}</div>
    <div id="hold">${holdTable()}</div></div>
  <div class="card"><b>Action</b>
    <div class="row">
      <div><label>action</label><select id="act"><option value="shield">Shield (public to private)</option><option value="unshield">Unshield (private to public)</option><option value="transfer">Private transfer</option></select></div>
      <div><label>asset</label><select id="mint">${mintOptions()}</select></div>
      <div id="custom-wrap" hidden style="flex:1"><label>mint address</label><input id="custom" style="width:100%" placeholder="SPL mint"></div>
      <div><label>amount</label><input id="amt" size="10" placeholder="0.0"> <button id="max" class="link">max</button></div>
    </div>
    <div class="row" id="to-wrap" hidden><div style="flex:1"><label id="to-label">recipient</label><input id="to" style="width:100%"></div></div>
    <div class="row"><button class="p" id="sim">Simulate</button><button id="send" disabled>Sign and send</button></div>
    <div class="mut">Simulation runs the exact transaction against live ${C.CLUSTER} state before you sign. Send stays disabled unless it passes.</div></div>
  <div id="out"></div>`;
  $("#refresh").onclick = () => refresh(true);
  $<HTMLSelectElement>("#src").onchange = (ev) => { const id = (ev.target as HTMLSelectElement).value; $<HTMLSelectElement>("#src").value = ctx!.source; openSource(id); };
  $("#disc").onclick = () => { conn = null; ctx = null; pending = null; draw(); };
  $("#sim").onclick = simulateNow;
  $("#send").onclick = signAndSend;
  $("#max").onclick = setMax;
  for (const id of ["#act", "#mint", "#custom", "#amt", "#to"]) $(id).addEventListener("input", onForm);
  onForm();
  drawReg();
}

function drawConnect() {
  const ws = W.wallets();
  const keep = document.querySelector("#out")?.innerHTML ?? ""; // a redraw (late wallets) must not wipe a message
  $("#app").innerHTML = `<div class="card"><b>Connect a wallet</b> <span class="mut">(set it to ${C.CLUSTER})</span><div class="row">${
    ws.length ? ws.map((w, i) => `<button class="p" data-w="${i}">${w.icon ? `<img src="${esc(w.icon)}" alt="">` : ""}${esc(w.name)}</button>`).join("") : '<span class="mut">No Solana wallet found in this browser. Install Solflare, Phantom or Backpack and reload.</span>'
  }</div>
  <div class="mut">Your wallet will then ask you to sign the Shielder unlock message twice (not a transaction, free). The signature derives your Shielder private key; it stays in this tab and is never sent anywhere. After connecting, "key source" opens balances made elsewhere: the Privacy Rings standard key (Solflare Private Mode, Jupiter) or the old Private Tx Simulator.</div></div><div id="out"></div>`;
  $("#out").innerHTML = keep;
  document.querySelectorAll<HTMLElement>("button[data-w]").forEach((b) => (b.onclick = () => (PROBE ? probe(ws[+b.dataset.w!]) : connect(ws[+b.dataset.w!]))));
  if (PROBE) say(`<div class="card"><b>Wallet test mode</b>: the button above asks your wallet to sign a harmless plain text (it unlocks nothing). If the wallet signs it here but blocked the Shielder key message, the block is about the key message, not this site.</div>`);
}

// Solflare blocks other sites from getting the Privacy Rings key message signed ("Scam site detected"),
// while it signs plain messages here (checked with ?probe=1 on 12-03). Say so plainly instead of a generic error.
/** An error whose message the app wrote for the user: shown as is, not passed through errText. */
class Explained extends Error {}
function keyRefused(wallet: string, why: string): string {
  if (/solflare/i.test(wallet)) return `Solflare blocked the key message. Solflare does not let other sites read its Private Mode key, so balances you shielded in Solflare can only be used inside Solflare. To use Shielder, connect another wallet (Phantom, Jupiter, Backpack). Nothing was signed or sent.`;
  return `${wallet} did not sign the key message (${why}). Some wallets refuse to sign Privacy Rings key messages for other sites; with this wallet, Shielder cannot read your private balance. Try another wallet. Nothing was signed or sent.`;
}

// ?probe=1: sign a harmless plain message on this same domain, to tell a domain block from a key-message block.
const PROBE = new URLSearchParams(location.search).has("probe");
async function probe(w: W.WsWallet) {
  try {
    const c = await W.connect(w);
    const sig = await W.signMessage(c, new TextEncoder().encode("Shielder wallet test (devnet).\nThis signature unlocks nothing and costs nothing."));
    say(`<div class="card"><span class="ok">Signed.</span> ${esc(w.name)} signs a plain message on this site (${sig.length}-byte signature). So a block on the Shielder key message is about that message, not this domain.</div>`);
  } catch (e) { say(`<div class="card bad">The wallet refused a harmless plain message too (${esc(errText(e))}). So the block is about this site (domain), not the key message.</div>`); }
}

async function connect(w: W.WsWallet) {
  try { conn = await W.connect(w); }
  catch (e) { conn = null; drawConnect(); return say(`<div class="card bad">${esc(errText(e))}</div>`); }
  await openSource("shielder");
}

/** Signs the key message of one registry entry (twice: the wallet must give the same key every time), then opens it. */
async function openSource(id: string) {
  if (!conn || busy) return;
  const d = D.derivation(id), w = conn.wallet;
  try {
    busy = true;
    let sign: () => Promise<Uint8Array>;
    if (d.how === "tspp") {
      const msg = C.derivationMessage(conn.account.address);
      // Prefer the wallet's off-chain message feature (Solflare, Jupiter): the wallet builds the envelope itself.
      // The key is only valid if the bytes it signed are exactly the SDK's derivation message, so compare them.
      sign = async () => {
        if (!W.hasOffchain(conn!)) return W.signMessage(conn!, msg);
        const o = await W.signOffchain(conn!, C.DERIVATION_TEXT);
        if (C.toHex(o.signed) !== C.toHex(msg)) {
          o.signature.fill(0);
          throw new Explained(`${w.name} signed the key text, but built a different message than the Privacy Rings standard (it signed ${o.signed.length} bytes starting ${C.toHex(o.signed.slice(0, 20))}…, the standard is ${msg.length} bytes starting ${C.toHex(msg.slice(0, 20))}…). That signature cannot open your private balance, so it was discarded. Nothing was sent.`);
        }
        return o.signature;
      };
      say(`<div class="card">Approve the message in your wallet. It starts with <code>TSPP/derive/v1</code>. It is not a transaction and costs nothing.</div>`);
    } else {
      const bytes = new TextEncoder().encode(d.text!);
      sign = () => W.signMessage(conn!, bytes);
      say(`<div class="card">Approve the <b>${esc(d.label)}</b> unlock message in your wallet. It is not a transaction and costs nothing.</div>`);
    }
    let sig: Uint8Array;
    try { sig = await sign(); }
    catch (e) { if (e instanceof Explained) throw e; throw new Explained(d.how === "tspp" ? keyRefused(w.name, errText(e)) : `${w.name} did not sign the ${d.label} unlock message (${errText(e)}). Nothing was signed or sent.`); }
    // A wallet whose signatures are not deterministic would derive a different key next time, and anything
    // shielded under this one would be stranded. Ask once more and refuse such wallets.
    say(`<div class="card">Approve the same message once more. This checks your wallet always gives the same key.</div>`);
    const again = await sign();
    if (C.toHex(again) !== C.toHex(sig)) throw new Explained("This wallet signed the same message differently twice. Its private key here would change every session, so it is not supported.");
    again.fill(0);
    let next: C.Ctx;
    if (d.how === "tspp") {
      try { next = C.openWallet(client, conn.account.address, sig); }
      catch { throw new Explained("The wallet returned a signature that is not a plain Ed25519 signature of the key message (it may have wrapped or altered the message). This wallet cannot be used for this key."); }
    } else next = await C.openTextKey(client, conn.account.address, sig, d.id);
    sig.fill(0);
    ctx = next; registered = null; pending = null; hold = [];
    busy = false;
    draw();
    await refresh(true);
  } catch (e) {
    const m = `<div class="card bad">${esc(e instanceof Explained ? e.message : errText(e))}</div>`;
    if (ctx) { draw(); refresh(); say(m); } else { conn = null; drawConnect(); say(m); }
  } finally { busy = false; }
}

async function refresh(full = false) {
  if (!ctx) return;
  try {
    if (full) $("#hold").innerHTML = '<span class="mut">syncing notes…</span>';
    pubSol = (await client.solanaRpc.getBalance(ctx.owner).send()).value as bigint;
    await C.sync(ctx);
    hold = await C.holdings(ctx);
    if (registered === null && ctx.source === "tspp") registered = !(await C.buildRegister(ctx).then((r) => !!r).catch(() => true));
    const keep = { act: $<HTMLSelectElement>("#act")?.value, mint: $<HTMLSelectElement>("#mint")?.value, amt: $<HTMLInputElement>("#amt")?.value, to: $<HTMLInputElement>("#to")?.value, custom: $<HTMLInputElement>("#custom")?.value };
    const out = $("#out")?.innerHTML ?? "";
    draw();
    if (keep.act) { $<HTMLSelectElement>("#act").value = keep.act; $<HTMLSelectElement>("#mint").value = keep.mint ?? C.SOL; $<HTMLInputElement>("#amt").value = keep.amt ?? ""; $<HTMLInputElement>("#to").value = keep.to ?? ""; $<HTMLInputElement>("#custom").value = keep.custom ?? ""; onForm(); }
    $("#out").innerHTML = out;
  } catch (e) { const h = $("#hold"); if (h) h.innerHTML = `<span class="bad">${esc(errText(e))}</span>`; }
}

function holdTable(): string {
  if (!hold.length) return '<div class="mut">No shielded balance found for this wallet.</div>';
  return `<table><tr><th>asset</th><th>shielded</th><th>notes</th></tr>${hold.map((h, i) => {
    const live = h.notes.filter((n) => !n.spent);
    return `<tr><td>${h.mint === C.SOL ? "SOL" : `<code title="${esc(h.mint)}">${esc(short(h.mint))}</code>`}${h.ring ? ` <span class="tag" title="ring ${esc(h.ring)}">ring-bound, view only</span>` : ""}</td>
      <td class="num">${C.fmt(h.amount, h.decimals)}</td>
      <td>${live.length ? `<details><summary>${live.length} unspent</summary><table>${live.map((n) => `<tr><td class="mut">leaf ${esc(n.leaf)}</td><td class="num">${C.fmt(n.amount, h.decimals)}</td><td class="mut">${n.reserved ? "reserved by a recent build (frees in 2 min)" : "spendable"}</td></tr>`).join("")}</table></details>` : `<span class="mut">${h.ring ? "" : "none"}</span>`}</td></tr>`;
  }).join("")}</table>`;
}
function mintOptions(): string {
  const mints = hold.filter((h) => !h.ring && h.mint !== C.SOL).map((h) => h.mint);
  return `<option value="${C.SOL}">SOL</option>${[...new Set(mints)].map((m) => `<option value="${esc(m)}">${esc(short(m))}</option>`).join("")}<option value="custom">other SPL mint…</option>`;
}
function drawReg() {
  const el = $("#reg"); if (!el) return;
  if (ctx && ctx.source !== "tspp") { el.innerHTML = `To receive privately into this balance, share its shielded address: <code>${esc(C.toHex((ctx.keys.address() as any).toBytes()))}</code>`; return; }
  if (registered) { el.innerHTML = "Registered: people can pay you privately at your Solana address."; return; }
  el.innerHTML = `Not registered: people can only pay you privately with your shielded address. <button id="regbtn">Register (one transaction, rent)</button>`;
  $("#regbtn").onclick = async () => {
    if (!ctx || busy) return;
    try { const r = await C.buildRegister(ctx); if (!r) { registered = true; return drawReg(); } await runSim(r); } catch (e) { say(`<div class="card bad">${esc(errText(e))}</div>`); }
  };
}

function form() {
  const act = $<HTMLSelectElement>("#act").value as "shield" | "unshield" | "transfer";
  const sel = $<HTMLSelectElement>("#mint").value;
  const mint = sel === "custom" ? $<HTMLInputElement>("#custom").value.trim() : sel;
  return { act, mint, amt: $<HTMLInputElement>("#amt").value, to: $<HTMLInputElement>("#to").value.trim() };
}
function onForm() {
  invalidate();
  const f = form();
  $("#custom-wrap").hidden = $<HTMLSelectElement>("#mint").value !== "custom";
  $("#to-wrap").hidden = f.act === "shield";
  $("#to-label").textContent = f.act === "transfer" ? "recipient: a registered Solana address, or a shielded address (hex)" : "send to Solana address (empty = your own wallet)";
}
function invalidate() { pending = null; const b = $<HTMLButtonElement>("#send"); if (b) b.disabled = true; }
async function setMax() {
  if (!ctx) return;
  const f = form();
  if (f.act === "shield") { if (f.mint === C.SOL) $<HTMLInputElement>("#amt").value = C.fmt(pubSol > 10_000_000n ? pubSol - 10_000_000n : 0n, 9); return; }
  const h = hold.find((x) => x.mint === f.mint && !x.ring);
  if (h) $<HTMLInputElement>("#amt").value = C.fmt(h.amount, h.decimals);
}

async function simulateNow() {
  if (!ctx || busy) return;
  invalidate();
  const f = form();
  try {
    busy = true; $("#sim").setAttribute("disabled", "");
    if (!f.mint) throw new Error("enter a mint address");
    const dec = await C.decimalsOf(client, f.mint);
    const amount = C.toUnits(f.amt, dec);
    say(`<div class="card">${f.act === "shield" ? "Building the transaction…" : "Building the transaction and its zero-knowledge proof (Helius attested prover, a few seconds)…"}</div>`);
    const built = f.act === "shield" ? await C.buildShield(ctx, f.mint, amount)
      : f.act === "unshield" ? await C.buildUnshield(ctx, f.mint, amount, f.to)
      : await (f.to ? C.buildTransfer(ctx, f.mint, amount, f.to) : Promise.reject(new Error("enter a recipient")));
    await runSim(built, dec);
  } catch (e) { say(`<div class="card"><b>Not simulated</b> <span class="bad">${esc(errText(e))}</span><div class="mut">Nothing was signed or sent.</div></div>`); }
  finally { busy = false; $("#sim")?.removeAttribute("disabled"); }
}

async function runSim(built: C.Built, dec = 9) {
  say(`<div class="card">Simulating against live ${C.CLUSTER} state…</div>`);
  const s = await C.simulate(ctx!, built.tx);
  const unit = built.mint === C.SOL ? "SOL" : short(built.mint);
  const rows: [string, string, string][] = [["your public SOL", C.fmt(s.pubBefore, 9), s.pubAfter != null ? C.fmt(s.pubAfter, 9) : "n/a"]];
  if (built.kind !== "register") rows.push([`your shielded ${unit}`, C.fmt(built.shBefore, dec), s.ok ? C.fmt(built.shAfter, dec) : "unchanged"]);
  if (built.kind === "unshield") rows.push([`destination ${built.note?.replace(/^to /, "") === ctx!.owner ? "(your wallet)" : short(built.note!.replace(/^to /, ""))}`, "", `+${C.fmt(built.amount, dec)} ${unit} public`]);
  if (built.kind === "transfer") rows.push(["recipient", "not visible to you", `+${C.fmt(built.amount, dec)} ${unit} private`]);
  say(`<div class="card"><b>Simulation: ${esc(built.kind)} ${built.amount ? `${C.fmt(built.amount, dec)} ${esc(unit)}` : ""}</b> ${s.ok ? '<span class="ok">PASSED</span>' : '<span class="bad">FAILED</span>'} <span class="mut">${s.cu ?? "?"} compute units</span>
    ${s.err ? `<div class="bad">${esc(sj(s.err))}</div>${sj(s.err) === '"AccountNotFound"' ? `<div class="bad">This wallet has no ${C.CLUSTER} SOL for fees.</div>` : ""}` : ""}
    <table><tr><th></th><th>before</th><th>after</th></tr>${rows.map((r) => `<tr><td>${esc(r[0])}</td><td class="num">${esc(r[1])}</td><td class="num">${esc(r[2])}</td></tr>`).join("")}</table>
    <div class="mut">${s.ok ? "Public SOL after comes from the simulation (fees included). Shielded after follows from the transaction as built, which the program accepted in simulation. Nothing is signed until you press Sign and send." : `The program rejected this transaction in simulation${/"Custom":"1"/.test(sj(s.err)) ? " (insufficient funds)" : ""}. Sending is blocked; nothing was signed.`}</div>
    <details><summary>program logs</summary><pre>${esc(s.logs.slice(-12).join("\n"))}</pre></details></div>`);
  if (s.ok) {
    pending = { built, at: Date.now() };
    const b = $<HTMLButtonElement>("#send"); if (b) b.disabled = false;
    if (built.kind === "register") await signAndSend();
  }
}

async function signAndSend() {
  if (!ctx || !conn || !pending || busy) return;
  if (Date.now() - pending.at > 60_000) { invalidate(); return say(`<div class="card bad">The simulation is over a minute old. Simulate again.</div>`); }
  const { built } = pending; invalidate();
  try {
    busy = true;
    say(`<div class="card">Approve the ${esc(built.kind)} in your wallet…</div>`);
    const bytes = new Uint8Array(getTransactionEncoder().encode(await C.cosign(ctx, built.tx))); // ring key first, then the wallet
    const signed = getTransactionDecoder().decode(await W.signTransaction(conn, bytes)) as Transaction;
    say(`<div class="card">Sent. Waiting for confirmation…</div>`);
    const sig = await C.sendSigned(ctx, signed);
    if (built.kind === "register") registered = true;
    await refresh();
    say(`<div class="card"><span class="ok">Landed.</span> ${esc(built.kind)} <a href="${explorer(sig)}" target="_blank" rel="noopener">view on explorer</a></div>`);
  } catch (e) { say(`<div class="card bad">${esc(errText(e))}</div>`); }
  finally { busy = false; }
}

init().catch((e) => ($("#app").innerHTML = `<div class="card bad">${esc(errText(e))}</div>`));

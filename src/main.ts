import {
  address, createKeyPairSignerFromPrivateKeyBytes, getBase64EncodedWireTransaction, getSignatureFromTransaction,
  getTransactionDecoder, getTransactionEncoder, signTransaction as kitSign, type Address, type KeyPairSigner, type Transaction,
} from "@solana/kit";
import {
  LocalKeys, ShieldedKeypair, SigningKey, SOL_MINT, Wallet, buildDepositTransaction, buildTransferTransaction,
  buildWithdrawalTransaction, createSprClient, initializePoseidon, syncWallet,
} from "@heliuslabs/spr";
import { SignedTeePolicy } from "@heliuslabs/spr/client";
import { ShieldedAddress } from "@heliuslabs/spr/keypair";
import { assertWithinCap, customText, fromUnits, isAllowed, presetMessage, toUnits, type Network } from "./lib.ts";
import * as W from "./wallet.ts";

const env = import.meta.env;
const NET_KEY = "shielder-network";
function chosenNetwork(): Network {
  let saved: string | null = null;
  try { saved = localStorage.getItem(NET_KEY); } catch { /* storage blocked */ }
  const n = saved ?? env.VITE_NETWORK;
  return n === "mainnet" ? "mainnet" : "devnet";
}
const NETWORK = chosenNetwork();
const MAX_SOL = env.VITE_MAX_SOL || "0.05", MAX_TOKEN = env.VITE_MAX_TOKEN || "5", ALLOWLIST = env.VITE_ALLOWLIST || "";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const val = (id: string) => $<HTMLInputElement>(id).value.trim();
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

/** One private balance: the keys that come from one signed text. */
interface Source { name: string; ring: KeyPairSigner; keys: LocalKeys; mine: ShieldedAddress; wallet: Wallet }
interface Session extends Source { conn: W.Connected; me: Address; others: Map<string, Source> }
interface Item { source: Source; mint: Address; amount: bigint; decimals: number; tx: Transaction }
let client: Awaited<ReturnType<typeof createSprClient>>;
let s: Session | null = null;
let pending: { title: string; tx: Transaction } | null = null;
let batch: Item[] = [];
let busy = false;

const out = (html: string) => { $("#out").innerHTML = html; };
const fail = (e: any) => out(`<div class="card bad">${esc(e?.message ?? e)}${e?.code ? ` <span class="mut">(${esc(e.code)})</span>` : ""}</div>`);
/** One action at a time, errors shown. */
async function guard(fn: () => Promise<unknown>) {
  if (busy) return;
  busy = true; document.body.classList.add("busy");
  try { await fn(); } catch (e) { fail(e); } finally { busy = false; document.body.classList.remove("busy"); }
}

const mintCache = new Map<string, { decimals: number; program?: Address }>();
async function mintInfo(mint: Address) {
  if (mint === SOL_MINT) return { decimals: 9, program: undefined };
  let i = mintCache.get(mint);
  if (!i) {
    const acc = await client.solanaRpc.getAccountInfo(mint, { encoding: "base64" }).send();
    if (!acc.value) throw new Error("token mint not found on " + NETWORK);
    const supply = await client.solanaRpc.getTokenSupply(mint).send();
    mintCache.set(mint, (i = { decimals: supply.value.decimals, program: acc.value.owner as Address }));
  }
  return i;
}
const label = (mint: Address) => (mint === SOL_MINT ? "SOL" : `${mint.slice(0, 4)}…${mint.slice(-4)}`);
const capFor = (mint: Address, decimals: number) => toUnits(mint === SOL_MINT ? MAX_SOL : MAX_TOKEN, decimals);

async function sync(slot?: bigint, source: Source = s!) {
  // The SDK reserves notes for 2 minutes whenever it builds a tx. A simulation must not lock them.
  const w = source.wallet as any;
  for (const r of w._activeReservations(BigInt(Date.now()))) w._releaseReservation(r.id);
  await syncWallet({ client, wallet: source.wallet, keys: source.keys, ...(slot ? { config: { requireSlot: slot } } : {}) });
}
const held = (source: Source = s!) => source.wallet.balances().filter((b) => b.amount > 0n);

async function derive(name: string, sig: Uint8Array): Promise<Source> {
  const seed = new Uint8Array(await crypto.subtle.digest("SHA-256", sig as BufferSource));
  const owner = ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(seed as never));
  const ring = await createKeyPairSignerFromPrivateKeyBytes(seed);
  const keys = LocalKeys.fromKeypair(owner, client.proofService);
  const mine = keys.address();
  seed.fill(0);
  return { name, ring, keys, mine, wallet: new Wallet({ identity: mine }) };
}

async function refresh(slot?: bigint) {
  await sync(slot);
  const pub = (await client.solanaRpc.getBalance(s!.me).send()).value;
  const rows: string[] = [];
  for (const b of held()) rows.push(`<tr><td title="${esc(b.mint)}">${esc(label(b.mint))}</td><td class="n">${fromUnits(b.amount, (await mintInfo(b.mint)).decimals)}</td></tr>`);
  $("#bal").innerHTML = `<div>Public: <span class="n">${fromUnits(pub, 9)}</span> SOL</div>
    <div>Private:</div><table>${rows.join("") || '<tr><td class="mut">nothing shielded yet</td></tr>'}</table>`;
}

async function connect(w: W.WsWallet) {
  const conn = await W.connect(w);
  const me = address(conn.account.address);
  if (!isAllowed(ALLOWLIST, me, NETWORK)) throw new Error(`${me} is not on the mainnet tester list (VITE_ALLOWLIST)`);
  const msg = new TextEncoder().encode(presetMessage("shielder", NETWORK));
  out(`<div class="card">Your wallet asks you to sign a text message. It unlocks your private balance.</div>`);
  const sig = await W.signMessage(conn, msg);
  // A wallet whose signatures are not deterministic would lock funds forever. Check once per wallet.
  const flag = `shielder-det:${NETWORK}:${me}`;
  let checked = false; try { checked = localStorage.getItem(flag) === "1"; } catch { /* storage blocked */ }
  if (!checked) {
    out(`<div class="card">Sign the same message once more: this checks your wallet always produces the same key.</div>`);
    if (hex(await W.signMessage(conn, msg)) !== hex(sig)) throw new Error("This wallet signs differently each time. Using it would lock your funds, so it is not supported.");
    try { localStorage.setItem(flag, "1"); } catch { /* ignore */ }
  }
  s = { ...(await derive("Shielder", sig)), conn, me, others: new Map() };
  draw(); out("");
  await refresh();
}

function recipientOf(text: string): Address | ShieldedAddress {
  if (/^[0-9a-f]{128,}$/i.test(text)) return ShieldedAddress.fromBytes(unhex(text));
  return address(text);
}

/** Simulate the built transaction on live chain state, show it, and only then allow signing. */
async function simulate(title: string, tx: Transaction, privateLine: string) {
  const wire = getBase64EncodedWireTransaction(tx);
  const pre = (await client.solanaRpc.getBalance(s!.me).send()).value;
  const r = (await client.solanaRpc.simulateTransaction(wire, {
    encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed",
    accounts: { encoding: "base64", addresses: [s!.me] },
  }).send()).value;
  const post = r.accounts?.[0]?.lamports;
  out(`<div class="card"><b>Simulation: ${esc(title)}</b> ${r.err ? '<span class="bad">FAILED</span>' : '<span class="ok">OK</span>'}
    <table><tr><td>Public SOL (from the simulation)</td><td>${fromUnits(pre, 9)} → ${!r.err && post != null ? fromUnits(BigInt(post), 9) : "unchanged"}</td></tr>
    <tr><td>Private (computed from your request, not decrypted from the simulation)</td><td>${r.err ? "unchanged" : esc(privateLine)}</td></tr>
    <tr><td>Compute units</td><td>${esc(r.unitsConsumed)}</td></tr></table>
    ${r.err ? `<div class="bad">${esc(json(r.err))}</div>` : ""}<pre>${esc((r.logs ?? []).slice(-6).join("\n"))}</pre>
    ${r.err ? "" : `<button class="p" id="send">Sign and send on ${NETWORK}</button>`}</div>`);
  batch = [];
  pending = r.err ? null : { title, tx };
  if (!r.err) $("#send").onclick = () => guard(send);
}

async function send() {
  if (!pending) return;
  const { title, tx } = pending; pending = null;
  out(`<div class="card">Approve in your wallet: ${esc(title)}</div>`);
  const bytes = new Uint8Array(getTransactionEncoder().encode(tx));
  let signed: any = getTransactionDecoder().decode(await W.signTransaction(s!.conn, bytes, NETWORK));
  if (hex(new Uint8Array(signed.messageBytes)) !== hex(new Uint8Array(tx.messageBytes))) throw new Error("The wallet changed the transaction, so what you simulated is not what would be sent. Nothing was sent.");
  if (s!.ring.address in signed.signatures && !signed.signatures[s!.ring.address]) signed = await kitSign([s!.ring.keyPair], signed);
  const sig = getSignatureFromTransaction(signed);
  const link = `<a target="_blank" rel="noreferrer" href="https://orbmarkets.io/tx/${esc(sig)}${NETWORK === "devnet" ? "?cluster=devnet" : ""}">${esc(sig.slice(0, 16))}…</a>`;
  out(`<div class="card">Sending ${link}. If anything fails now, check this link before retrying.</div>`);
  await client.solanaRpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  const slot = await client.confirmTransaction(sig);
  out(`<div class="card"><span class="ok">Landed</span> ${link}</div>`);
  await refresh(slot);
}

const mintField = () => (val("#mint") ? address(val("#mint")) : SOL_MINT);

async function shield() {
  await sync();
  const mint = mintField(), i = await mintInfo(mint), amount = toUnits(val("#amt"), i.decimals);
  assertWithinCap("shield", amount, capFor(mint, i.decimals), true);
  let spl = {};
  if (mint !== SOL_MINT) {
    const res = await client.solanaRpc.getTokenAccountsByOwner(s!.me, { mint }, { encoding: "jsonParsed" }).send();
    const best = res.value.find((a) => BigInt(a.account.data.parsed.info.tokenAmount.amount) >= amount);
    if (!best) throw new Error("no token account of yours holds that amount");
    spl = { asset: mint, splTokenAccount: best.pubkey, splTokenProgram: i.program };
  }
  const have = s!.wallet.balance(mint).amount;
  const tx = await buildDepositTransaction({ client, feePayer: s!.me, recipient: s!.mine, amount, ...spl });
  await simulate(`shield ${val("#amt")} ${label(mint)}`, tx, `${fromUnits(have, i.decimals)} → ${fromUnits(have + amount, i.decimals)}`);
}

async function transfer() {
  await sync();
  const mint = mintField(), i = await mintInfo(mint), amount = toUnits(val("#amt"), i.decimals);
  assertWithinCap("transfer", amount, capFor(mint, i.decimals), false);
  const have = s!.wallet.balance(mint).amount;
  if (amount > have) throw new Error("more than your private balance");
  const to = val("#to");
  if (!to) throw new Error("enter a recipient");
  out(`<div class="card">Building the proof (a few seconds)…</div>`);
  const tx = await buildTransferTransaction({ client, wallet: s!.wallet, keys: s!.keys, feePayer: s!.me, recipient: recipientOf(to), amount, ...(mint === SOL_MINT ? {} : { asset: mint }) });
  await simulate(`send ${val("#amt")} ${label(mint)} privately to ${to.slice(0, 8)}…`, tx, `${fromUnits(have, i.decimals)} → ${fromUnits(have - amount, i.decimals)}`);
}

async function unshield(mint: Address, amount: bigint, to: Address) {
  const i = await mintInfo(mint);
  assertWithinCap("unshield", amount, capFor(mint, i.decimals), to === s!.me);
  const have = s!.wallet.balance(mint).amount;
  if (amount > have) throw new Error("more than your private balance");
  out(`<div class="card">Building the proof (a few seconds)…</div>`);
  const tx = await buildWithdrawalTransaction({ client, wallet: s!.wallet, keys: s!.keys, feePayer: s!.me, recipient: to, amount, ...(mint === SOL_MINT ? {} : { asset: mint, splTokenProgram: i.program! }) });
  await simulate(`unshield ${fromUnits(amount, i.decimals)} ${label(mint)} to ${to === s!.me ? "your wallet" : to.slice(0, 8) + "…"}`, tx, `${fromUnits(have, i.decimals)} → ${fromUnits(have - amount, i.decimals)}`);
}

/** The texts to search besides Shielder. Validated before the wallet is asked to sign any of them. */
function extraTexts(): [string, string][] {
  if (NETWORK !== "devnet") return [];
  const list: [string, string][] = [];
  if ($<HTMLInputElement>("#ptxsim")?.checked) list.push(["Old Private Tx Simulator", presetMessage("ptxsim", NETWORK)]);
  [...document.querySelectorAll<HTMLTextAreaElement>(".xmsg")].forEach((el, i) => {
    if (el.value.trim()) list.push([`Your text ${i + 1}`, customText(el.value, NETWORK)]);
  });
  return list;
}

/** Search every source, then build and simulate one withdrawal to your own wallet per asset found. */
async function withdrawAll() {
  pending = null; batch = [];
  const texts = extraTexts();
  const sources: Source[] = [s!];
  for (const [name, text] of texts) {
    let source = s!.others.get(text);
    if (!source) {
      out(`<div class="card">Sign to search "${esc(name)}":<pre>${esc(text)}</pre></div>`);
      s!.others.set(text, (source = await derive(name, await W.signMessage(s!.conn, new TextEncoder().encode(text)))));
    }
    if (!sources.some((x) => hex(x.mine.toBytes()) === hex(source.mine.toBytes()))) sources.push(source);
  }
  const rows: string[] = [], items: Item[] = [];
  const row = (a: string, b: string, c: string) => rows.push(`<tr><td>${esc(a)}</td><td>${esc(b)}</td><td>${c}</td></tr>`);
  const bad = (e: any) => `<span class="bad">${esc(e?.message ?? e)}${e?.code ? ` (${esc(e.code)})` : ""}</span>`;
  for (const source of sources) {
    out(`<div class="card">Searching "${esc(source.name)}" and building proofs…</div>`);
    try { await sync(undefined, source); } catch (e) { row(source.name, "could not read", bad(e)); continue; }
    const found = held(source).sort((a, b) => Number(a.mint === SOL_MINT) - Number(b.mint === SOL_MINT));
    if (!found.length) row(source.name, "nothing found", "");
    for (const b of found) {
      try {
        const i = await mintInfo(b.mint), what = `${fromUnits(b.amount, i.decimals)} ${label(b.mint)}`;
        try {
          const tx = await buildWithdrawalTransaction({ client, wallet: source.wallet, keys: source.keys, feePayer: s!.me, recipient: s!.me, amount: b.amount, ...(b.mint === SOL_MINT ? {} : { asset: b.mint, splTokenProgram: i.program! }) });
          const r = (await client.solanaRpc.simulateTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }).send()).value;
          if (r.err) row(source.name, what, bad("simulation failed: " + json(r.err)));
          else { items.push({ source, mint: b.mint, amount: b.amount, decimals: i.decimals, tx }); row(source.name, what, '<span class="ok">simulation OK</span>'); }
        } catch (e) { row(source.name, what, bad(e)); }
      } catch (e) { row(source.name, label(b.mint), bad(e)); }
    }
  }
  batch = items;
  out(`<div class="card"><b>Withdraw everything to your wallet</b> <code>${esc(s!.me)}</code><table>${rows.join("")}</table>
    <div class="mut">One transaction per asset, one approval in your wallet. Each was simulated on its own.</div>
    ${items.length ? `<button class="p" id="sendall">Sign all ${items.length} and send on ${NETWORK}</button>` : ""}</div>`);
  if (items.length) $("#sendall").onclick = () => guard(sendAll);
}

async function sendAll() {
  const items = batch; batch = [];
  if (!items.length) return;
  out(`<div class="card">Approve ${items.length} transaction(s) in your wallet.</div>`);
  const enc = getTransactionEncoder(), dec = getTransactionDecoder();
  const returned = await W.signTransactions(s!.conn, items.map((x) => new Uint8Array(enc.encode(x.tx))), NETWORK);
  // Check every one before sending any.
  const signed: any[] = returned.map((bytes, n) => {
    const t: any = dec.decode(bytes);
    if (hex(new Uint8Array(t.messageBytes)) !== hex(new Uint8Array(items[n]!.tx.messageBytes))) throw new Error("The wallet changed a transaction, so what you simulated is not what would be sent. Nothing was sent.");
    return t;
  });
  const lines: string[] = [];
  const show = (extra = "") => out(`<div class="card">${lines.join("<br>")}${extra}</div>`);
  let last: bigint | undefined;
  for (const [n, item] of items.entries()) {
    const what = esc(`${fromUnits(item.amount, item.decimals)} ${label(item.mint)} (${item.source.name})`);
    let link = "";
    try {
      let t = signed[n];
      const ring = item.source.ring;
      if (ring.address in t.signatures && !t.signatures[ring.address]) t = await kitSign([ring.keyPair], t);
      const sig = getSignatureFromTransaction(t);
      link = `<a target="_blank" rel="noreferrer" href="https://orbmarkets.io/tx/${esc(sig)}${NETWORK === "devnet" ? "?cluster=devnet" : ""}">${esc(sig.slice(0, 16))}…</a>`;
      show(`<br>Sending ${what}: ${link}`);
      await client.solanaRpc.sendTransaction(getBase64EncodedWireTransaction(t), { encoding: "base64", preflightCommitment: "confirmed" }).send();
      last = await client.confirmTransaction(sig);
      lines.push(`<span class="ok">Landed</span> ${what}: ${link}`);
    } catch (e: any) {
      lines.push(`<span class="bad">Not confirmed</span> ${what}: ${esc(e?.message ?? e)} ${link ? `Check ${link} before retrying.` : ""}`);
    }
    show();
  }
  await refresh(last);
}

function showWallets(ws: W.WsWallet[]) {
  const box = $("#wallets");
  box.hidden = false;
  if (!ws.length) {
    box.innerHTML = '<span class="mut">No compatible wallet found.</span>';
    return;
  }
  box.innerHTML = ws.map((w, i) => `<button data-w="${i}">${esc(w.name)}</button>`).join("");
  box.querySelectorAll<HTMLElement>("[data-w]").forEach((b) => (b.onclick = () => guard(() => connect(ws[Number(b.dataset.w)]!))));
}

function draw() {
  if (!s) {
    const ws = W.wallets();
    $("#app").innerHTML = `<div class="card"><button class="p" id="connect">Connect wallet</button> <span class="mut">set it to ${NETWORK}</span><div id="wallets" class="row" hidden></div></div>`;
    $("#connect").onclick = () => {
      if (ws.length === 1) { guard(() => connect(ws[0]!)); return; }
      showWallets(ws);
    };
    return;
  }
  $("#app").innerHTML = `
    <div class="card"><b>Balances</b> <span class="mut">${esc(s.me)}</span><div id="bal" class="mut">loading…</div>
      <div class="mut">Your private receiving address (share it to be paid):</div><code>${hex(s.mine.toBytes())}</code>
      <div class="row"><button id="refresh">Refresh</button><button id="disconnect">Disconnect</button></div></div>
    <div class="card"><b>Withdraw everything</b>
      <div class="mut">Searches your Shielder balance${NETWORK === "devnet" ? " and the sources below" : ""}, then withdraws all of it to your own wallet.</div>
      ${NETWORK === "devnet" ? `<label><input type="checkbox" id="ptxsim" checked style="display:inline;width:auto"> Old Private Tx Simulator</label>
      <div id="xmsgs"></div><button id="addmsg">Add another app's sign text</button>
      <div class="mut">Paste the whole message that app asked you to sign, domain included, character for character. Only works for apps that build keys the same way. Never paste a text someone sent you.</div>` : ""}
      <div class="row"><button class="p" id="all">Search and simulate</button></div></div>
    <div class="card"><b>Move funds</b> <span class="mut">(Shielder balance)</span>
      <label>token mint (empty = SOL)<input id="mint"></label>
      <label>amount<input id="amt" inputmode="decimal" placeholder="0.01"></label>
      <label>recipient (for send: a Shielder receiving address or a registered Solana address; for unshield: empty = you)<input id="to"></label>
      <div class="row"><button class="p" id="shield">Simulate shield</button><button class="p" id="transfer">Simulate send</button><button class="p" id="unshield">Simulate unshield</button></div>
      <div class="mut">Beta cap per operation: ${esc(MAX_SOL)} SOL or ${esc(MAX_TOKEN)} tokens. Unshielding to your own wallet is not capped.</div></div>`;
  // Any edit voids the last simulation.
  const voidSim = () => { if (pending || batch.length) { pending = null; batch = []; out(""); } };
  const watch = (el: Element) => el.addEventListener("input", voidSim);
  document.querySelectorAll("#app input").forEach(watch);
  if (NETWORK === "devnet") $("#addmsg").onclick = () => {
    const box = document.createElement("label");
    box.innerHTML = 'sign text<textarea class="xmsg" rows="4" spellcheck="false"></textarea><button type="button">Remove</button>';
    box.querySelector("button")!.onclick = (e) => { e.preventDefault(); box.remove(); voidSim(); };
    $("#xmsgs").append(box);
    watch(box.querySelector("textarea")!);
    voidSim();
  };
  $("#refresh").onclick = () => guard(() => refresh());
  $("#disconnect").onclick = () => guard(async () => {
    const conn = s!.conn;
    // Forget the keys first, so a wallet that fails to disconnect cannot leave the session open.
    s = null; pending = null; batch = []; out(""); draw();
    await W.disconnect(conn);
  });
  $("#all").onclick = () => guard(withdrawAll);
  $("#shield").onclick = () => guard(shield);
  $("#transfer").onclick = () => guard(transfer);
  $("#unshield").onclick = () => guard(async () => {
    await sync();
    const mint = mintField(), i = await mintInfo(mint);
    await unshield(mint, toUnits(val("#amt"), i.decimals), val("#to") ? address(val("#to")) : s!.me);
  });
}

async function init() {
  const pick = $<HTMLSelectElement>("#net");
  pick.value = NETWORK;
  // A reload is the simplest way to guarantee no key, balance or simulation crosses networks.
  pick.onchange = () => {
    try { localStorage.setItem(NET_KEY, pick.value); } catch { pick.value = NETWORK; return fail(new Error("this browser blocks storage, so the network cannot be switched")); }
    location.reload();
  };
  $("#real").hidden = NETWORK !== "mainnet";
  await initializePoseidon();
  client = await createSprClient({
    solanaRpcUrl: `${location.origin}/rpc/${NETWORK}`,
    indexerUrl: `${location.origin}/rpc/${NETWORK}/v1/spr`,
    proverUrl: `${location.origin}/rpc/${NETWORK}/v1/spr`,
    allowInsecureHttp: location.protocol === "http:",
    proverTee: SignedTeePolicy.forNetwork(NETWORK),
  } as never);
  W.discover(() => { if (!s) draw(); });
  draw();
}
init().catch(fail);

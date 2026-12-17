// Transcript verification, run in the browser of whoever asks. Nothing here is
// trusted from Pyre's server: the page hands over files it already checked
// against their on-chain hashes, and this worker re-derives everything else.
//
//   1. snarkjs verifyFromR1cs on the last contributed key: every contribution
//      in its history builds on the previous one, starting from the circuit
//      and the public stage one
//   2. if the ceremony is closed: apply the beacon (the ledger's header hash,
//      2^10 iterations) to get the final key, verify that too, and export its
//      verifying key so the page can hash it the way the contract does
importScripts("/snarkjs.min.js");

const mem = (data) => ({ type: "mem", data });

onmessage = async (e) => {
  const { r1cs, ptau, head, beacon } = e.data;
  const lines = [];
  // snarkjs reports each contribution it checks through the logger.
  const log = {
    info: (m) => { lines.push(String(m)); postMessage({ stage: "log", line: String(m) }); },
    debug() {},
    warn: (m) => { lines.push("warn: " + m); postMessage({ stage: "log", line: "warn: " + m }); },
    error: (m) => { lines.push("error: " + m); postMessage({ stage: "log", line: "error: " + m }); },
  };
  try {
    postMessage({ stage: "verify-head" });
    let t = performance.now();
    const ok = await snarkjs.zKey.verifyFromR1cs(mem(r1cs), mem(ptau), mem(head), log);
    postMessage({ stage: "verified-head", ok, ms: Math.round(performance.now() - t) });
    if (!ok || !beacon) return postMessage({ stage: "done", ok });

    postMessage({ stage: "beacon" });
    t = performance.now();
    const out = { type: "mem" };
    await snarkjs.zKey.beacon(mem(head), out, beacon.name, beacon.hash, beacon.iterExp, { info() {}, debug() {}, warn() {}, error() {} });
    const fin = out.data;
    postMessage({ stage: "verify-final" });
    const okF = await snarkjs.zKey.verifyFromR1cs(mem(r1cs), mem(ptau), mem(fin), log);
    const vk = await snarkjs.zKey.exportVerificationKey(mem(fin));
    postMessage({ stage: "done", ok: okF, final: fin, vk, ms: Math.round(performance.now() - t) }, [fin.buffer]);
  } catch (err) {
    postMessage({ stage: "error", error: String(err && err.message ? err.message : err) });
  }
};

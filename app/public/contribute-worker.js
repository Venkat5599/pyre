// The contribution runs here, in a dedicated worker. The randomness that makes
// it a contribution is created here, mixed into the key by snarkjs, and dies
// with this worker: it is never posted back, stored, or sent anywhere. Only the
// new key file leaves. The page terminates the worker when it is done.
importScripts("/snarkjs.min.js");

const quiet = { info() {}, debug() {}, warn() {}, error() {} };
const mem = (data) => ({ type: "mem", data });

onmessage = async (e) => {
  const { prev, r1cs, ptau, name, typed } = e.data;
  try {
    postMessage({ stage: "verify" });
    const ok = await snarkjs.zKey.verifyFromR1cs(mem(r1cs), mem(ptau), mem(prev), quiet);
    if (!ok) throw new Error("the current key does not verify against the circuit and stage one; refusing to build on it");

    postMessage({ stage: "contribute" });
    const random = crypto.getRandomValues(new Uint8Array(64));
    let entropy = Array.from(random, (b) => b.toString(16).padStart(2, "0")).join("") + (typed || "");
    const out = { type: "mem" };
    await snarkjs.zKey.contribute(mem(prev), out, name || "pyre contributor", entropy, quiet);
    random.fill(0);
    entropy = null;
    postMessage({ stage: "done", key: out.data }, [out.data.buffer]);
  } catch (err) {
    postMessage({ stage: "error", error: String(err && err.message ? err.message : err) });
  }
};

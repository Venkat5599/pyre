// Starting a ceremony, in a worker: read the circuit, and make its first key
// (snarkjs zkey new) from the circuit and the public stage-one file. The first
// key has no secret in it; every later contribution adds one.
importScripts("/snarkjs.min.js");

const mem = (data) => ({ type: "mem", data });
const quiet = { info() {}, debug() {}, warn() {}, error: (m) => postMessage({ stage: "log", line: String(m) }) };

onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.op === "info") {
      const i = await snarkjs.r1cs.info(mem(m.r1cs), quiet);
      postMessage({ stage: "info", info: {
        bn254: String(i.prime) === "21888242871839275222246405745257275088548364400416034343698204186575808495617",
        nConstraints: i.nConstraints, nPubInputs: i.nPubInputs,
        nPrvInputs: i.nPrvInputs, nOutputs: i.nOutputs, nVars: i.nVars,
      } });
    } else if (m.op === "setup") {
      const out = { type: "mem" };
      await snarkjs.zKey.newZKey(mem(m.r1cs), mem(m.ptau), out, quiet);
      postMessage({ stage: "done", key: out.data }, [out.data.buffer]);
    }
  } catch (err) {
    postMessage({ stage: "error", error: String(err?.message ?? err) });
  }
};

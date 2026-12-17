#!/bin/zsh
# Wait for a ceremony's beacon ledger, then finalize, register and attest twice.
#   rehearsal/seal-when-ready.sh <id>
set -e
cd "${0:A:h}"
ID=${1:?ceremony id}
C=$(python3 -c "import json;print(json.load(open('../deployments/testnet.json'))['ceremony'])")
N=$(stellar contract invoke --network testnet --source pyre-opener --id $C --send no -- ceremony --id $ID 2>/dev/null | python3 -c "import json,sys;print(json.load(sys.stdin)['beacon_ledger'])")
[ "$N" -gt 0 ] || { echo "ceremony $ID has no beacon ledger"; exit 1; }
while true; do
  L=$(curl -s "https://horizon-testnet.stellar.org/ledgers?order=desc&limit=1" | python3 -c "import json,sys;print(json.load(sys.stdin)['_embedded']['records'][0]['sequence'])")
  [ "$L" -gt "$N" ] && break
  sleep 30
done
echo "ledger $N closed (now $L)"
node ceremony.mjs finalize $ID
node ceremony.mjs attest $ID pyre-alice
node ceremony.mjs attest $ID pyre-bob
echo "sealed"

#!/usr/bin/env bash
# Measure parse latency on the VM (S4.7), after deploy.sh. Run as `ubuntu`:
#
#   /opt/voe/app/deploy/oracle/llm-latency.sh
#
# Parses one order the rules handle (fast path, no model) and three phrasings
# that need the language model, inside the running app container, and prints
# how long each took. Nothing is drafted, stored or audited. The first model
# call after a restart also includes loading the model (deploy.sh pre-loads it).
set -euo pipefail
# shellcheck source=deploy/oracle/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_env_file

dc exec -T app node --input-type=module -e "
import { parseUtterance } from '/app/server/dist/services/parser/pipeline.js';
const timeout = process.env.LLM_TIMEOUT_MS;
console.log('model ' + process.env.LLM_MODEL + ', LLM_TIMEOUT_MS ' + timeout);
const cases = [
  'Buy 100 shares of Apple at 195.50',
  'grab me a hundred apple at one ninety five and change if you can',
  'lets unload two hundred microsoft, whatever the market gives',
  'put me in for a couple hundred nvidia somewhere around one forty',
];
for (const text of cases) {
  const t0 = Date.now();
  let result;
  try {
    const r = await parseUtterance(text);
    result = r.kind + (r.path ? ' via ' + r.path : '');
  } catch (e) {
    result = 'error: ' + (e && e.message);
  }
  console.log(String(Date.now() - t0).padStart(7) + ' ms  ' + result.padEnd(22) + '  ' + JSON.stringify(text));
}
"

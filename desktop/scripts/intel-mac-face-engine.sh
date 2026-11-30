#!/usr/bin/env bash
# Intel Mac app only: the face engine (onnxruntime-node) stopped including
# Intel Mac files after version 1.23.2, so the Intel build uses that
# version. Apple Silicon and Windows keep the version in package.json.
# Run after `npm ci`, on an Intel Mac, before building the app.
set -euo pipefail
ORT_INTEL=1.23.2
if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != x86_64 ]; then
  echo "Not an Intel Mac: nothing to do"; exit 0
fi
for i in 1 2 3; do npm install --no-save --no-audit --no-fund "onnxruntime-node@$ORT_INTEL" && break; [ $i = 3 ] && exit 1; sleep 20; done
test -f node_modules/onnxruntime-node/bin/napi-v6/darwin/x64/onnxruntime_binding.node
# The Intel app carries only Intel parts.
rm -rf node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64
node -e "
const ort = require('onnxruntime-node');
ort.InferenceSession.create('models/' + require('fs').readdirSync('models').find(f => f.endsWith('.onnx')))
  .then(s => console.log('Intel Mac face engine', require('onnxruntime-node/package.json').version, 'ok:', s.inputNames.join(',')))
  .catch(e => { console.error(e); process.exit(1); });
"

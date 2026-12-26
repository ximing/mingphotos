#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
IDE="${DEVECO_HOME:-/Applications/DevEco-Studio.app/Contents}"
export DEVECO_SDK_HOME="$IDE/sdk"
export JAVA_HOME="$IDE/jbr/Contents/Home"
export PATH="$IDE/tools/node/bin:$IDE/tools/ohpm/bin:$JAVA_HOME/bin:$PATH"
node --input-type=module -e "import { checkOriginals } from './scripts/check-originals.mjs'; checkOriginals()"
"$IDE/tools/hvigor/bin/hvigorw" --mode module -p product=default -p module=entry@default -p buildMode=debug assembleHap --no-daemon "$@"

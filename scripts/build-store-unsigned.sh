#!/bin/bash
# Assemble a picker-only release candidate from an unsigned checkout.
# Use a git archive of the intended revision to avoid local signing settings.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n "${HARMONY_CLI_HOME:-}" ]]; then
  export DEVECO_SDK_HOME="$HARMONY_CLI_HOME/sdk"
  export PATH="$HARMONY_CLI_HOME/bin:$HARMONY_CLI_HOME/tool/node/bin:$PATH"
  hvigor="$HARMONY_CLI_HOME/bin/hvigorw"
else
  IDE="${DEVECO_HOME:-/Applications/DevEco-Studio.app/Contents}"
  export DEVECO_SDK_HOME="$IDE/sdk"
  export JAVA_HOME="$IDE/jbr/Contents/Home"
  export PATH="$IDE/tools/node/bin:$IDE/tools/ohpm/bin:$JAVA_HOME/bin:$PATH"
  hvigor="$IDE/tools/hvigor/bin/hvigorw"
fi
node --input-type=module <<'JS'
import {readFileSync} from 'node:fs'
import {checkOriginals} from './scripts/check-originals.mjs'
function parsed(file) {
  try { return JSON.parse(readFileSync(file,'utf8')) }
  catch { throw new Error('请使用仓库中的原始配置模板，未读取到有效 JSON') }
}
const app = parsed('build-profile.json5').app
if (app?.signingConfigs?.length !== 0 || app.products?.some(p=>p.signingConfig)) {
  throw new Error('请从 git archive 解压并使用无签名配置的源码副本。请保留本机签名设置。')
}
const permissions = parsed('entry/src/main/module.json5').module.requestPermissions.map(p=>p.name).sort()
if (permissions.join(',')!=='ohos.permission.GET_NETWORK_INFO,ohos.permission.INTERNET,ohos.permission.STORE_PERSISTENT_DATA') {
  throw new Error('手选版只接受两项网络权限和接续编号持久化权限。')
}
checkOriginals()
JS
"$hvigor" --mode project -p product=default -p buildMode=release assembleApp --no-daemon
node scripts/check-store-app.mjs
echo '已构建未签名的发布候选包。正式提交还需发布签名与校验。'

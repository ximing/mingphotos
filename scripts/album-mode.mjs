// Default packages use the system picker. Enable the declaration only after
// the developer account and the signing profile both have the Photos ACL.
import fs from 'node:fs'
const name = 'ohos.permission.READ_IMAGEVIDEO'
const flag = process.argv[2]
if (!['--enable', '--disable'].includes(flag)) throw new Error('使用 --enable 或 --disable')
const file = new URL('../entry/src/main/module.json5', import.meta.url)
const source = fs.readFileSync(file, 'utf8')
const manifest = JSON.parse(source)
const current = manifest.module.requestPermissions
if (!Array.isArray(current)) throw new Error('无法识别权限清单')
manifest.module.requestPermissions = current.filter(p => p.name !== name)
if (flag === '--enable') {
  manifest.module.requestPermissions.push({
    name, reason: '$string:backup_reason', usedScene: {abilities: ['EntryAbility'], when: 'inuse'}
  })
}
const next = JSON.stringify(manifest,null,2) + '\n'
if (next !== source) fs.writeFileSync(file, next)
console.log(flag === '--enable' ? '相册版声明已开启，须使用具有相册读取授权的签名。' : '已切回标准选择器版本。')

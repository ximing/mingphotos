# 映日 · Ming Photos

适用于 HarmonyOS 6.0 及以上手机和平板的个人相册客户端。用现有群晖 Synology Photos 浏览家庭照片和视频。原片库继续使用群晖。映日 0.3.0 支持把手机或平板上选中的原件单向备份到个人空间，兼容原有备份流程。浏览操作只读，没有移动、删除、覆盖或自动释放空间的入口。无需部署额外服务。

**先看[验收清单](ACCEPTANCE.md)。** 0.3.0 新增备份前核对、上次手选清单、单项重试和更换连接确认。0.2.4 修复了 MatePad 桌面卡片的换图操作。0.2.3 调整了播放画面比例，视频使用[等比例居中显示](https://developer.huawei.com/consumer/en/doc/harmonyos-references/arkts-apis-media-e)。默认版本使用系统选择器。自动扫描相册需要单独的华为授权和签名。

## 先看效果

- **Mac 旧版样例**　双击 `release/映日-离线预览.html`。在时间线上点开示例，按左右方向键浏览，点击「播放动态」看配套短片，点爱心查看桌面精选。这份 0.1 交互样例保留最早的浏览流程。新版界面请查看本地 release 目录中的原生预览截图和验收说明。刷新页面会重置选择。这是单独的交互样例，原生界面和系统卡片需要在鸿蒙上验证。
- **鸿蒙**　安装调试包后点「浏览离线演示」。进入「视频」可看演示短片。点击「回忆」看往年同日，点击「备份」模拟一次传输。点右上角设置，可退出演示并连接真实相册。

## 应用市场手选版

登录前可直接阅读[隐私政策](docs/privacy.html)。打开真实相册会先询问是否同意连接，取消后仍可浏览演示。政策源文件位于 `docs/privacy.zh-CN.json`，改动后运行 `node scripts/build-privacy.mjs` 同步应用内正文与公开 HTML。执行 `node scripts/build-privacy.mjs --check` 检查一致性。

发布时从待发布提交的 `git archive` 解压到空目录，保留原工程的本机调试配置。进入解压目录，运行 `bash scripts/build-store-unsigned.sh` 构建手选版。检查脚本要求 release 模式、手机和平板、两项网络权限，并核对图标、卡片与演示资源。正式发布需另用匹配的发布证书和本应用的发布 Profile 签名，使用华为签名工具验签，并用 `node scripts/check-store-app.mjs <已签名.app>` 复核内容。密钥、签名配置和个人资料不入库。DevEco Studio 可能在本机写入 `build-profile.json5`，提交前务必确认 `app.signingConfigs` 仍为空数组。

## 在手机或平板上调试

1. 用 DevEco Studio 打开包含 `AppScope` 的项目根目录。项目使用 6.0.2 SDK，最低 API 20，目标 API 22。应用标识为 `plus.aimo.mingphotos`。
2. 连接开启开发者模式和 USB 调试的手机或平板，在设备上确认本机调试授权。DevEco Studio 的设备菜单应出现该设备。
3. 在 **File → Project Structure → Project → Signing Configs** 中选择当前项目的调试签名，可使用 **Automatically generate signature** 登录华为开发者账号并绑定设备。选定设备和 `entry` 模块后点 Run。签名配置、密钥、设备信息仅保留在本机。注意 DevEco Studio 可能改写 `build-profile.json5`，提交前检查差异。
4. 仓库内的默认配置构建 **未签名 HAP**，无法直接安装到零售设备。[华为真机调试说明](https://developer.huawei.com/consumer/cn/doc/app/agc-help-debug-overview-0000001955332054/)及[自动签名说明](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-signing-auto/)。

## 连接自己的群晖

手机或平板接入家庭 Wi-Fi。用有目标相册访问权限的普通 DSM 账号，建议先只开放少量测试素材。

| 输入框 | 填写方式 |
| --- | --- |
| HTTPS 地址 | 与证书匹配的主机名和端口，例如 `photos.example.com:5001`。可带 `https://`，省略端口时走 443。不要填 QuickConnect ID 或带路径的分享链接。 |
| 局域网 IP | 家庭网络已能正确解析时留空。域名指向外网时，填 NAS 的内网 IPv4，例如 `192.168.1.25`。只在本次应用连接内指定解析，仍校验原域名和证书。 |
| 账号、密码、两步验证码 | 账号启用两步验证时一起填入当前验证码。不提供验证码时可能需要重新输入密码。 |

成功后从「个人空间」打开时间线。点空间名称或右上角设置可切换共享空间。只有查看权限的共享文件夹可能不提供整个共享空间的时间线。

- **照片**　按拍摄日分组，每次加载 72 项。照片与精选网格按应用窗口宽度显示 3～8 列，支持平板分屏。滑到末尾继续翻页。缩略图可能还没有生成，点开可试「查看原图」。双击或双指缩放，左右滑动切换。
- **视频**　进入视频页打开一段，默认连续播放，可关闭。播放器先试原片，再试群晖提供的播放流。指定内网 IP 时用鸿蒙媒体资源加载器按段获取。此路径要求服务端能返回有效的 HTTP 206 分段数据，服务端忽略分段请求时可兼容不超过 16 MiB 的完整 MP4。超过上限会停止收取本次响应。具体解码能力取决于设备。
- **动态照片**　群晖标为 live 的项目可试播放动态。分离文件只在已加载项目中查找同一空间、目录、同名、拍摄时间相近且符合长度限制的唯一 MP4，点「试播同名短片」确认。短片始终作为独立文件保留。部分 JPEG 可点「查找内嵌动态」，从原图尾部识别和临时提取 MP4。无法从静态预览恢复已丢失的动作或声音。原图下载上限 45 MB。不同代华为手机的实际文件格式仍需样本验证。
- **搜索**　点击放大镜，按已加载项目的文件名或日期筛选。输入 `2025`、`2025-08` 或 `2025-08-23` 后点「查日期」，按日期请求当前空间。动态筛选依赖群晖媒体类型。DJI 按文件名开头的 `DJI_` 或 `DJI-` 匹配。没有语义识别。
- **精彩时刻**　播放视频时点「记住这一刻」。点时间标记可提前 3 秒回看。标记在本机保存，上限 500 个，离线演示标记只在当前演示中有效。
- **窗口适配**　[旋转遵循系统开关](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/module-configuration-file/)。登录页在直板手机和外屏使用单栏，横向平板和接近方形的展开屏使用左图右表单。手机横屏和上下悬停时，宽度足够就将地址与账号并排。应用按窗口宽高调整导航、网格和回忆卡片。设备报告有效半折折痕时，导航与列表、图片与控制区分开显示。
- **小屏浏览**　大图下方按可用宽度显示最多 7 张相邻预览，空间不足时自动收起。视频页使用 16∶9 封面，标题显示文件名，窄屏每行一段，宽屏每行最多 6 段。
- **回忆**　今日推荐按日期打散近期照片。历史上的今天尝试向当前群晖空间请求过去 12 年同日样本，最多一页 72 项，合并已载入的同日照片。服务器不支持时间条件时限于已载入项目。
- **桌面卡片**　在照片上点爱心，在「回忆」里点「添加」，也可以从应用图标的服务卡片入口选择「今日推荐」或「历史上的今天」，尺寸 2×2 或 2×4。每日计划在 08:30 更新，具体时机由系统调度。今日推荐优先往年今日，可换图。历史上的今天只轮播往年同日，候选为空会提示。只使用主动选出的本机预览，桌面可直接看到这些照片。点击卡片可回到对应照片，冷启动可能需要再次登录。登录真实账号后再看演示时，已有桌面精选会保留。

## 用手机或平板备份

1. 登录后进「备份」，默认仅 Wi-Fi。手动选择最多 50 项。可以单独选动态照片，在系统图库保留动态开关。选择器临时授权只涵盖本次选中内容。
2. 核对目标群晖、账号、个人目录与预计大小。点「查看」展开文件名和大小，每页 5 项，动态短片的额外大小可能要导出后才能确认。明确确认后，逐项导出到应用临时目录并调用 [File Station 上传接口](https://global.download.synology.com/download/Document/Software/DeveloperGuide/Package/FileStation/All/enu/Synology_File_Station_API_Guide.pdf#page=69)。账号需要 File Station 访问和个人 Photos 目录的读写、文件校验权限。写入 `/home/Photos/MobileBackup/映日/YYYY/MM`，按设备本地时间归档。即使正在看共享空间，目标也是自己的个人空间。等待 [Synology Photos 建立索引](https://kb.synology.com/en-au/DSM/help/SynologyPhotos/managing_photos?version=7) 后在个人空间刷新时间线。
3. 同名时核对大小与远端 MD5，一致则跳过，内容不同时用稳定的摘要后缀另存，仍冲突会停下。不会扫描其他备份目录查重。动态照片用同一主文件名保存图片和 MP4，两个文件都校验成功才记为完成。若中途断开，先前已写入的文件可能保留，重试时再核对。群晖是否显示为一张动态照片取决于格式和索引。
4. 「暂停」允许当前文件先完成，离开前台后在下个文件前暂停。重试按文件进行，未提供字节级断点续传。若还有后续文件，可点「仅重试这一项」，该项成功后会暂停。重启后在「上次手选」查看未完成项，用「重选未完成的文件」一次选齐并再次确认。文件身份、大小或动态状态不一致时会停止。已在群晖写入但来不及记录的文件会再次校验。确认下一批时将替换上次清单。
5. 导出期间需要一个文件组的空闲空间，API 20 兼容上传还需额外一份临时文件。未申请位置权限，系统可能隐去部分拍摄元数据。

### 可选的相册自动备份

标准构建只声明联网与网络状态权限，使用[系统选择器授权的 URI](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/arkts-apis-photoaccesshelper-photoaccesshelper)。若需前台扫描，先按[华为的受限权限说明](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/restricted-permissions/)为应用申请 `ohos.permission.READ_IMAGEVIDEO`，获得[含相应 ACL 的签名 Profile](https://developer.huawei.com/consumer/cn/doc/app/agc-help-apply-acl-0000002394212138?docScope=all) 后，使用以下构建开关。签名时核对应用包名、证书和 Profile 中的授权，调试时还需核对设备。打开声明本身不会授予权限。签名缺失时设备可能报 9568289。

```sh
node scripts/album-mode.mjs --enable
bash scripts/build.sh
node scripts/check-hap.mjs --album
node scripts/album-mode.mjs --disable
```

在获准的相册版内点「授权并选择相册」，选择一个来源，可勾选普通视频，明确开启后先从头备份。再次登录、回到前台、前台每 5 分钟扫描元数据。按相册内的文件版本标识核对两轮后再导出，完成前复查。连续变动时停止，不推进记录。升级自旧版会完整核对一次，平时只处理新增和变化的文件。可用「重新核对整个相册」复查远端是否仍保有文件。退出账号会关闭自动备份。没有后台常驻服务。离线演示遵循当前版本的能力。手选版只模拟选择指定项目，相册版还可体验选择虚构相册。

## 隐私与范围

密码与会话仅在内存中使用，重新启动需要登录。成功登录后会在应用沙箱保存连接地址和账号名。临时浏览缓存上限 120 MB，另存至多 24 张桌面小图。手选清单只在本机保留最近确认的一批，包含文件名、大小、核对标识、动态类型、状态与已校验目标路径。不会持久化手选图库 URI。地址和账号相同、仅修改内网 IP 时，登录成功后须确认是同一台群晖才沿用记录。不同服务器或账号会提示清除，取消可保留原记录。确认退出或切换后清除本机精选、视频时间标记、清单和备份配置，并通知桌面刷新。移出精选不会影响 NAS。缺少设备签名、证书无效、播放失败时不要清理手机或相机上的原件。

应用使用 DSM 登录和 Synology Photos 的网页接口。Photos 的方法和参数可能随套件升级变化。参考[登录指南](https://kb.synology.com/en-us/DG/DSM_Login_Web_API_Guide/3)、[社区 Photos API 整理](https://github.com/zeichensatz/SynologyPhotosAPI)与[不同套件版本实测](https://github.com/cmeans/mcp-synology/blob/main/docs/specs/photos-module-spec.md)。未包含云 AI、自动剪辑、手机后台备份、远程中继或公网访问配置。

## 构建与回归测试

本机有 DevEco Studio 6.0.2、Node 26。可设置 `DEVECO_HOME` 指向其他 DevEco 安装目录的 Contents。应用本身无第三方运行时依赖。

```sh
bash scripts/build.sh
node --test tests/*.test.mjs
tsc --strict --noEmit --target es2020 --module esnext entry/src/main/ets/core/*.ts
node scripts/check-hap.mjs
node scripts/preview.mjs
```

原生构建输出在 `entry/build/default/outputs/default/`。离线预览脚本会把媒体及控件打进单一 HTML。原始插画与短片已经随源码提供，只有重制演示素材时才需要 `scripts/scenes.mjs`、rsvg-convert 和 FFmpeg。

构建和验包会运行原件保护源码检查，阻止当前写法下未审核的请求、覆盖参数和图库写入。仍需要真机与独立备份验证。

测试直接运行非 UI 的 ArkTS 逻辑，以模拟响应覆盖登录、翻页、设备端文件、卡片和视频分段请求。0.2.2 至 0.2.4 使用独立的 DSM 普通用户，在 MatePad 上验证了登录、日期查询、视频播放、手选上传、重复备份与桌面卡片换图和跳转，详见[验收记录](ACCEPTANCE.md)。浏览原图和备份都要保留手机上的原件，直至核对真实华为动态照片和相机视频的动作、声音与拍摄时间。

### 可选的真实群晖验收

`node scripts/nas-check.mjs --preflight <证书域名:端口> <内网IPv4>` 只检查 TLS 和接口版本。参数中的地址替换为实际值。需要上传时，使用专门隔离的普通账号 `mingphotos_test`，仅用于这次验收，个人空间为空或仅含脚本此前写入的样本。使用 `--run` 取代 `--preflight`，从本机凭据管理工具通过标准输入管道提供密码和可选的第二行验证码。密码不放在命令参数、源码或日志中。

该脚本会检查 4 份内置样本及目标路径，写入时不覆盖、不清理文件，复选后核对文件及索引。日期固定在 2026 年 12 月 26 日和前一年同日。遇到未识别的相册内容会停止，包括平板另行上传的测试素材。不要为了重跑而删除照片。真实群晖测试独立于默认的离线测试。

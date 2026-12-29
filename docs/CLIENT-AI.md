# 客户端 AI 策略开发

在同盟等待室的观战席一行点击「导入客户端 AI 文件夹」。屏幕较矮时，入口在房间顶部，显示为「↑ AI」或「AI」。请选择根目录同时包含 `bot.json` 和 `bot.js` 的文件夹。每个浏览器页面最多保留 8 个不同的构建。

导入多个目录后，房主可以给每个 AI 席位分别选择策略。由其他玩家导入时，需要该玩家点击「接管此 AI」确认。刷新页面会清空当前浏览器页面的策略。如果席位提示「请重新导入客户端 AI」，由代跑者重新导入原文件夹即可。同名但内容不同的包通过构建摘要区分。

[最小示例](examples/client-ai/bot.js)和[清单](examples/client-ai/bot.json)是可以直接导入的示例；它演示怎样检查当前窗口、上次反馈和剩余时间，并在合法时发出准备动作。返回 `null` 时系统按当前窗口执行原有默认选择。

另有[商店采购示例](examples/client-ai-shop/bot.js)和它的[清单](examples/client-ai-shop/bot.json)。可以连续导入两个示例目录，给不同 AI 席位分别选择。

## 观战和续玩

- 只想观战时，房主可先转为观战者，再添加一至四个 AI。全 AI 对局由房主和指定的第二名观战者（如有）在整备阶段用原版准备按钮或空格确认。点击左侧头像切换战场，AI 操作日志支持移动、缩放和查看上回合。
- 对局左下角和结算页都可导出操作日志。打开「统计数据」中的「本地存档」可查看本浏览器在当前站点保存的最近 10 局，或用「导入操作日志」打开 JSON。域名或端口变化时，原站点的存档不会自动迁移。只有含战场记录的回合能播放。
- 需要在新服继续时，使用「导出私人存档」。无插件的官方对局在整备开始和开战前保存可用的恢复点。每位出战真人都可单独保存全队进度，全 AI 局由观战房主保存。新服必须使用相同框架、规则版本和对局内容。在本地存档中导入后选一个已有恢复点，队友用房间码加入，优先按原昵称认领席位。恢复局不计入统计。
- **私人存档仅限可信成员使用。** 文件包括各席位的手牌、商店和随机状态，请勿公开分享。普通操作日志只用于复盘，不能凭它认领席位。客户端策略源码不随存档迁移，在新页面需重新导入。

## 服务器选项

- `SP_PLAYER_DECISION_TIME_SCALE` 默认值为 `1000`，可设置为大于 0 且不超过 1000 的数。值为 `1` 时使用原版计时。该倍率用于限时真人选择、委托 AI 整备和版本主机的无响应检测。原版本身不限时的阶段保持不限时。
- 服务端默认把操作日志写入 `logs/matches`。可用 `SP_OPERATION_LOG_DIR` 指定静态目录以外的目录，设置为 `off` 则关闭该文件输出。恢复文件单独保存在 `logs/recovery`。容器换代前如需保留服务端记录，请持久化可写的 `logs` 目录。
- 服务器的代码、游戏素材和客户端策略分别准备。沿用 0.4.2 对应的 `public/assets`、`public/fonts` 及本地索引 `data/local-assets.json`、`data/local-fx.json`。本地提取的素材与索引没有随 Git 源码分发。缺图先核对网络请求和文件内容，尤其是 `/assets/local/ui/outer/` 及 `/assets/ui/bondBoardIcon/`。

## 文件与执行

- `bot.json` 的必填字段为 `id`（小写英文字母开头，最多 32 个字母、数字或连字符）、`name`（最多 64 字符）、`version`（三段数字）、`gameVersions`（兼容的官方规则集 ID）。可选 `gameData: true` 请求与房间版本一致的公开规则表。
- `bot.js` 默认导出同步函数 `decide(observation, gameData)`。允许相对路径静态导入目录内其他 `.js` 模块。模块依赖不能成环。清单加源码上限 6 MiB，最多 64 个 JS 文件，返回包上限 8192 字符。
- 每个 AI 席位单独运行 Worker；正常决策窗口之间模块内变量可继续用。策略需要容忍 Worker 重新初始化。SES 沙箱仅提供语言能力和受限数学函数，隔离网页、网络、宿主文件、时钟和随机源。源码留在运行它的浏览器，服务器登记构建摘要等元数据。加载和单次响应都有超时，超时可终止 Worker。普通 TypedArray 和 ArrayBuffer 可用，框架没有设置单个分配或 Worker 堆内存的专用上限。
- 确认过的策略委托仍受动作校验。每次请求附带不可重用的 `id`，绑定运行者、对局、AI 席位和窗口。服务器拒绝带未知外层字段的请求。内层动作被拒时，后续观察通过 `feedback.error` 返回原因，可用新的请求 ID 重试。超时、放弃或用尽动作数会触发后备策略。策略抛错或 Worker 超时时，框架会在 `action: null` 之外附带最长 160 字符的 `failure` 原因，复盘把它们分别记为“客户端策略异常”和“客户端超时”；真正的主动 `null` 记为“客户端交回操作”。

经房主分配且运行者确认后，运行策略的客户端会收到被委托 AI 席位的可见数据，包含该席位的私有商店和手牌。合法但质量较差的操作会照常执行。

## 站位复盘日志

策略可选实现 `decide.placementDiagnostic = () => report`。Worker 在策略提交整备 `g.ready` 时读取报告。报告只进导出与服务端归档。服务端照常校验动作，记录只用于复盘，由提交方自报。

报告结构为 `{ mode, selected, candidateCount, units, candidates }`。模式为 `heuristic`、`visible-wave`、`visible-boss`、`insufficient-candidates`、`forecast-not-run`、`package-budget`、`package-error` 或 `package-fallback`。`selected` 是候选索引。若选择在后续复核生成的额外阵型或没有阵型，使用 `null`。`forecast-not-run` 表示策略生成了候选但没有执行该次预演。

`units` 提供最多 32 组 `[uid, id]`，用于识别候选阵容中没有最终上场的干员。每个候选为 `{ index, positions, picks, result }`，最多六个。`positions` 为 `[uid, row, col, dir]`，`picks` 为 `[uid, rule, score, bestRawScore]`。每组最多 24 条。`rule` 为 `boss-reach`、`safety`、`safety-fallback`、`high-ground`、`on-route` 或 `score`。同时记录该次逐人搜索的原始最高分，以便查出是哪条优先规则改变了排序。`result` 为 `{ leaks, kills, time, cleared, layers, bossDamage }` 或 `null`。其中时间为秒，层数为预演新增层数。没跑完的候选可以用 `null`。候选经过调整后如无原始逐人分数，`picks` 可为空。服务端校验固定字段和数量，旧策略可以省略报告。

## 观察和动作

`observation.v` 为 `sp-aibot/1`，另含 `id`、`strategy`、`context`、`public` 和 `own`。同一窗口的后续观察可带 `feedback: { ok: true }` 或 `{ error }`。

- `context` 包含 `kind`、`window`、`match`、`gameVersion`、`actions`、`budgetMs`、`remaining`、`forecastEnabled`、`operationIntervalMs`。策略草拟窗口还给出当前可选的 `bands`。`operationIntervalMs` 为兼容字段，当前固定为 `0`。
- 整备窗口与房间共用截止时间。服务器和浏览器 Worker 都不再单独限制 60 秒。限时整备时，`budgetMs` 是收到该次请求前服务端算出的剩余毫秒数。每次行动扣减同一份预算。无时限整备时 `untimed: true`，服务端和 Worker 都不启动超时计时器。为兼容旧包，`budgetMs` 此时仍传数值 `2147483647`。请优先判断 `untimed`。
- 其他决策窗口仍最多 5 秒，房间截止更早时按房间截止。导入时的 8 秒校验上限单独计算。每个窗口最多尝试 64 次动作，见 `remaining`。操作之间没有人工等待。
- 浏览器遇到请求限流或应答超时时，使用同一动作编号退避重发。服务器只接受一次。新连接替换旧连接时，服务端为尚未回答的请求换发编号，保留上次反馈、截止时间和剩余次数。普通状态同步不会打断决策。真正断线、策略报错或主动交回时仍由服务器接手。
- `public` 提供公开回合、战场、BAN 位、己方成员、当前草拟和已公开的首领信息。`own` 提供该席位的资金、商店、棋盘、候补、奖励、盟约、技能和敌人预览等已有视图。整备或选卡窗口可读部署格与队友侦察信息。各窗口的字段按游戏状态出现，调用方需要判断缺省值。
- `own.activeBounties` 是整备或选卡窗口里本席效果栏的已选悬赏，条目含 `id`、`roundsLeft` 和与悬赏选择相同结构的 `card`。`roundsLeft: null` 表示之后每场都生效。
- 服务器只发送本席最近一次已结算的战报摘要 `battle`。浏览器按席位缓存已经收到的摘要，每回合保留最新一份，最多 64 个回合。它在每个窗口的首份观察里向 Worker 提供本地 `battleHistory`，Worker 重建后仍可恢复。刷新页面、房间关闭、对局结算或切换新对局时清空缓存。
- `own.nextEnemies` 与敌情界面同源，提供当前待战波次的上下路入口、敌种、数量、出场时间、是否飞行和首领起点（如已公开）。`gameData.waves` 提供公开波次模板中的路线坐标。策略可据此推导进攻路线；同入口存在多条可能路线时，接口没有提供该批敌人在实际模拟中的 `routeIndex`。
- 预演开关控制内置 AI 的预演。自定义策略若实现预演，先检查 `context.forecastEnabled`，用公开规则、本席位观察和玩家可访问的敌情估算。策略观察没有真实对局种子、未来的商店结果、共享池内部库存或其他席位商店。关闭开关依赖自定义策略遵守契约，服务器仍只接受普通玩家动作。

| `context.kind` | 允许动作 |
| --- | --- |
| `briefing` | `g.bondGroup` |
| `loadout` | `g.aiLoadout` |
| `recruit` | `g.diyBring` |
| `band` | `g.band`、`g.bandSkip`、`g.bandFocus` |
| `card` | `g.choice` |
| `offer` | `g.offer`、`g.offerRefresh` |
| `prep` | `g.buy`、`g.sell`、`g.move`、`g.refresh`、`g.freeze`、`g.levelUp`、`g.equip`、`g.unequip`、`g.art`、`g.destroy`、`g.reward`、`g.choice`、`g.command`、`g.commandChoice`、`g.ready`（仅 `true`） |

动作载荷与[协议校验表](../shared/protocol.js)一致，直接返回含 `t` 的对象，不带 `rid`。例如冻结是 `{ t: 'g.freeze' }`；刷新成功后下次观察的 `own.shop` 为刷新后的内容。动作被拒仍需处理服务器返回的 `feedback.error`。

多个插件同时发放奖励 `offer` 时，同席按窗口顺序逐个处理。非阻塞奖励与机变选卡 `card` 或整备 `prep` 重叠时，服务端在奖励提交、交回或超时后重新检查席位和阶段，再发出仍有效的请求。奖励若耗尽所有可选牌的库存，选卡阶段自动结束。房间倒计时照常进行。

### 开局为普通干员选技能

简报阶段会给受委托的每个 AI 席位一个 `loadout` 窗口。如有委托 AI 决定共享盟约分组，此窗口在分组确定后开放。策略可以提交例如 `{ t: 'g.aiLoadout', entries: { [baseChessId]: { skill: 1 } } }`。技能索引从 0 开始，`1` 表示二技能。使用游戏数据里可选的普通棋子 ID，以及同时适用于普通和精锐形态的技能索引。

成功提交一次后结束窗口，整备开始前可在本席观察的 `own.loadout` 中读取选择。省略的干员走游戏默认技能。返回 `null` 或超时则沿用当前配置。该动作仅限开局简报，且仅接受技能字段。自选干员仍由选中的助战槽位决定技能。

# 社区 AI Bot 编写指南

建立 `ai-bots/<策略名>/<版本>/bot.js`，默认导出一个同步决策函数。每次输入一个观察，返回一个普通玩家操作，或者返回 `null` 交给内置 AI。游戏执行后会用更新的观察调用下一步，因此要根据实际商店和反馈继续决策。

```js
export default function decide({ context, own }) {
  if (context.kind === 'band' && context.bands.length) {
    return { t: 'g.band', bandId: context.bands[0] };
  }
  if (context.kind === 'prep') {
    const slot = own.shop.slots.findIndex(item =>
      item?.kind === 'chess' && !item.sold && item.price <= own.funds);
    if (slot >= 0 && !own.hand.some(piece => piece?.kind === 'chess')) return { t: 'g.buy', slot };
  }
  return null;
}
```

可以用 `import { score } from './lib/score.js'` 拆分代码。相对导入只能解析到同一策略版本目录内的 JS 文件。每个版本最多 32 个 JS 文件，合计最多 512 KiB。可选的 `bot.json` 可以设置显示名和适用版本。

```json
{
  "name": "我的策略",
  "gameVersions": ["act3autochess@V3_1", "act2autochess"]
}
```

## 观察与操作

- `context.kind` 是 `band`（开局策略）、`card`（公共机变）、`prep`（休整）或 `offer`（玩法交互）。`actions` 是可提交的动作类型，`remaining` 是剩余次数，`budgetMs` 是收到观察前测得的剩余毫秒数。开局提供 `bands`。
- `public` 包括当前地图、公开禁用盟约、队伍摘要与公共选牌。`own` 包括本席棋盘、商店、资金和敌人预览，休整时还有 `deployTiles`，每项为 `{row,col,type}`。
- `feedback` 为上一步的 `{ok:true}` 或 `{error:"错误码"}`。`battle` 是上一场已结算战斗的本席统计，包括总伤、治疗、承伤、击杀。
- `context.forecastEnabled` 是房间设置。社区脚本没有预演接口，内置 AI 接手时遵循这个开关。

| 操作 | 返回值示例 |
| --- | --- |
| 选开局策略 | `{"t":"g.band","bandId":"band_id"}` |
| 购买 / 刷新 / 冻结 | `{"t":"g.buy","slot":0}` / `{"t":"g.refresh"}` / `{"t":"g.freeze"}` |
| 升本 / 卖牌 | `{"t":"g.levelUp"}` / `{"t":"g.sell","uid":12}` |
| 部署并朝向 | `{"t":"g.move","uid":12,"to":{"area":"board","row":10,"col":6},"dir":"RIGHT"}` |
| 装备 | `{"t":"g.equip","itemUid":13,"targetUid":12}` |
| 晋升奖励 | `{"t":"g.reward","idx":0}`。下一次观察会显示新的奖励。 |
| 公共或个人机变 | `{"t":"g.choice","idx":0}`。个人选择另传 `choiceId`。 |
| 主动策略 | `{"t":"g.command","effectId":"effect_id","target":{}}`。指定目标时用 UID、槽位或地图坐标。 |
| 休整完成 | `{"t":"g.ready","ready":true}` |

槽位从 0 开始，朝向为 `UP`、`RIGHT`、`DOWN`、`LEFT`。一轮决策最多 64 次操作，一个窗口最多占用 5 秒，限时窗口还会给回退预留一半剩余时间。模块中的变量仅在当前决策窗口的多次调用之间保留。

脚本在独立进程的 SES 沙箱中执行。脚本没有 Node API、文件、网络、时钟、游戏对象、种子或卡池访问权限。沙箱拦截外部模块、动态导入及异步脚本，服务器还会逐项校验动作。发现脚本超时、异常或非法返回结构时，由内置策略完成当前窗口。外援自选、随机性、战斗结算和观战准备仍由游戏控制。

[可运行的策略文件夹](examples/ai-bot/first-deploy/)演示选开局、购买后交给内置 AI 部署。[安装说明](AI-BOT-STRATEGIES.md)

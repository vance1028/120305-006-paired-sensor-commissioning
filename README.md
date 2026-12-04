# 售后替换传感板的成对校验和现场续用

## 现场资料

boards 的 face 为方向，pair 有需共同校验的能力。rig 的 loaded 与 sample 不同，sample 包括 clockGroup 及捕获窗口。旧架的 slot 要通过 slots 的现场绑定解释。desk 的 issued 和 returned 是物理交接。claims 标明已保留的客户与需要的能力。

测试输入的独立能力可按在位板身份与合格 observation 验证。能力 scope 字段给该次所证结论。配对组合换板之后需要重新验证，属于同一 clockGroup 的样本还有最大允许时差。

一份资料描述的是同一段现场时间线：`at` 是这段时间内的业务时刻，单位由资料自行约定。证据只在它自己的时刻之前成立；晚到的合格 observation 可以补早先的结论，但不会把已经重开的服务重新变成“成对可用”。

## 三条容易混淆的结论

* **资源已加载不是配对证明。** `rig` 里 `kind:"loaded"` 只说明控制器见过这块板，所以它不能单独证明新旧板已经按同一采样时钟配对。配对要在同一个 `clockGroup` 里各有一份 `sample`，两份样本的 `at` 差值不超过该 `pair` 的 `maxSkew`，再有一份 `scope` 等于配对能力的合格 `observation`，且这份 observation 不早于最近一次换板；这三类证据（`loaded`、同组 `sample`、合格 `observation`）在报告里分别列出编号。
* **旧架只报相对槽号。** `slots` 的 `active:[起,止)` 是该绑定成立的时间窗。绑定失效后，同一个槽号不再指向原来那块板；原板被换到别的生产线时，不能再拿旧的同槽记录把它算进校验组合。
* **配对功能停用不等于整线停用。** 单板只要有合格的在位 observation，就可以先恢复可独立测量的端口。成对能力可以等第二片备板，或用 `trial` 里仍成立、成员仍在位的已证组合接续。

`desk` 是实物台账：`issued` 把一片板交到现场，只有 `returned` 才记作实物归还。测试没过不会自动把现场拿走的板记回可借队列。

## 本地终端

使用 Node.js 24，所有设备、工位及订单标识均为合成数据。启动将监听回环地址的临时端口，并输出含 port 的 JSON。需要固定本地端口时使用第二个参数。多个终端可以分别启动，可从下列现场资料拆分出各自所需的数据流。

    node tools/station.mjs inputs.json
    npm test

本地通讯使用 TCP 和逐行 UTF-8 JSON。按流名读取的请求包含 op=read、stream、cursor、size。游标是从 0 开始的数组位置，页长取 1 至 100。替身回复 kind=page、stream、next、end、records。一页读取未推进其他连接，游标不是业务时间。

送入替身的指令包含 op=submit、id 和 data。终端把收到的内容写到自己的标准输出，并回 kind=receipt 及原 id。收讫仅表示消息抵达终端，业务行为及设备结果由对应来件证明。

`inputs.json` 是协议自测用的小样本。`scenarios/aftermarket.json` 是另一组板号、方向和客户订单的完整时间线，供演练使用。

## 演练

    node tools/drill.mjs scenarios/aftermarket.json            # 直接按资料结算
    node tools/drill.mjs scenarios/aftermarket.json --field-port 41001 --desk-port 41002
                                                               # 同时从现场替身与维修站替身取原始记录

不带端口时，演练直接读资料，并把每一步的结论、证据编号和动作写成一页 JSON。带端口时，演练通过 TCP 从现场替身读回 `boards`/`pair`/`rig`/`slots`/`observations`/`trial`/`services`，从维修站替身读回 `desk`/`claims`/`orders`/`stock`，成果里每条 `cited` 都标出记录来自 `field` 还是 `desk`；任何一条业务结论都必须能指回具体记录编号，替身的收讫本身不算业务证明。检查点计划（`drill`）属于演练脚本，不由替身下发；两个替身都没有该流时，按一段汇总结算。

演练覆盖的顺序是：

1. 缺一个接线端口：原板被拆，旧槽绑定失效；同槽号不再指向换走的板。
2. 新换板申请与备件借出：方向要对上被换的腿；实物交接以 `issued` 为准。
3. 独立服务恢复：只凭在位板自己的合格独立 observation。
4. 成对重新运行：要求同组样本、允许时差与换板后的合格成对 observation 同时成立；接线端口也要到位。不成立时报告等第二片备板或已证试跑组合接续。
5. 下一件备件能否出库：未归还借件、同序列件已在别处、与另一现场的试跑窗口重叠，都会阻止出库；试跑没过不产生 `returned`。

## 模块

* `tools/model.mjs`：资料归一、槽绑定、样本与 observation 的证据判定、借用与试跑台账。
* `tools/drill.mjs`：按时间线结算各阶段的结论与证据；可作为库引用。
* `tools/station.mjs`：本地替身；只搬运记录，不承担业务判断。

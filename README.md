# 售后替换传感板的成对校验和现场续用

## 现场资料

boards 的 face 为方向，pair 有需共同校验的能力。rig 的 loaded 与 sample 不同，sample 包括 clockGroup 及捕获窗口。旧架的 slot 要通过 slots 的现场绑定解释。desk 的 issued 和 returned 是物理交接。claims 标明已保留的客户与需要的能力。

测试输入的独立能力可按在位板身份与合格 observation 验证。能力 scope 字段给该次所证结论。配对组合换板之后需要重新验证，属于同一 clockGroup 的样本还有最大允许时差。

## 本地终端

使用 Node.js 24，所有设备、工位及订单标识均为合成数据。启动将监听回环地址的临时端口，并输出含 port 的 JSON。需要固定本地端口时使用第二个参数。多个终端可以分别启动，可从下列现场资料拆分出各自所需的数据流。

    node tools/station.mjs inputs.json
    npm test

本地通讯使用 TCP 和逐行 UTF-8 JSON。按流名读取的请求包含 op=read、stream、cursor、size。游标是从 0 开始的数组位置，页长取 1 至 100。替身回复 kind=page、stream、next、end、records。一页读取未推进其他连接，游标不是业务时间。

送入替身的指令包含 op=submit、id 和 data。终端把收到的内容写到自己的标准输出，并回 kind=receipt 及原 id。收讫仅表示消息抵达终端，业务行为及设备结果由对应来件证明。

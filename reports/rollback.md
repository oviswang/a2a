# 回退

演练都在本机的临时数据库上完成，用虚构数据，**没有在真实部署上演练过**。

| 场景 | 命令或做法 | 结果 | 环境 | 证据 | 复核人 |
|---|---|---|---|---|---|
| 暂停写入、连接器和导出，退掉核心以外的结构，再升回来 | `make rollback-demo` | 通过。组织、数量、摘要、许可一致，新增事件仍在 | 本机临时库 | `reports/evidence/rollback-demo.txt` | 待指定 |
| 备份后恢复到空库 | `make backup-demo` | 通过。恢复后连接全部撤销，写入保持暂停。备份之后撤销的权限会恢复，要重做 | 本机临时库 | `reports/evidence/backup-demo.txt` | 待指定 |
| 测试副本升级后退回，与快照比对 | `node --test tests/integration/migration.test.ts` | 通过 | 本机临时库 | `reports/evidence/migration.txt`（N02） | 待指定 |
| 导入旧格式资料后退回快照 | `node scripts/legacy-import.ts rollback` | 通过，只用虚构旧包 | 本机临时库 | `reports/evidence/migration.txt` | 待指定 |
| 关闭业务连接，在途事件停下，再从历史重建 | 所有者暂停或撤销连接。从历史重建还没有命令，只在测试里跑过 | 通过 | 本机临时库 | `reports/evidence/receipts.txt` | 待指定 |
| 退回只用手动查找和提交 | 关闭事件扩展 | 通过 | 本机，替身服务 | `reports/evidence/egress.txt`（C02） | 待指定 |
| 方法出问题，切回旧版 | 维护人确认切换；旧版许可失效时保持暂停 | 通过 | 本机临时库 | `reports/evidence/evaluation.txt`（T10） | 待指定 |
| 停止一类客户端的自动查找，再恢复 | `LOOKUP_OFF_FOR`，`docs/deploy.md` 第八节 | 通过。其他客户端和本人开口的查找照常，恢复后没有多出权限。托管平台上**未演练** | 本机临时库 | `tests/integration/lookup-limits.test.ts` | 待指定 |
| 关闭组织学习的新增功能 | `ORG_LEARNING=off`，`docs/deploy.md` 第七、八节 | 通过。只停新增的动作，旧流程的整套测试在关闭时照常通过。开关之前准备好的不再执行。托管平台上**未演练** | 本机临时库 | `tests/integration/org-learning-switch.test.ts` | 待指定 |
| 只退代码：旧版服务 `12f5421` 和 `9719cac` 在 046 的结构上运行 | 两个版本各自的整套集成测试，加上已有新数据时的一次手动试验 | 旧流程通过。每版只有两项迁移测试不同，因为它们逐列比对，多了 046 的 `agent` 列。**旧代码不会撤回离开的人留下的问题**，所以先用 `ORG_LEARNING=off`。这次只在本机跑过，没有可重跑的脚本，托管平台上**未演练** | 本机临时库 | 无运行记录；做法见 `docs/deploy.md` 第七节 | 待指定 |
| 停止全部写入、停用服务登录名 | `docs/deploy.md` 第八节 | 手动试过一次：写入被拒，查找仍可用，读取正文也会停；恢复后正常。没有可重跑的脚本，托管平台上**未演练** | 本机临时库 | 无运行记录 | 待指定 |
| 托管平台上退回上一版代码 | `docs/deploy.md` 第七节 | **未演练** | 无 | 无 | 待指定 |

## 正式回退的顺序

1. 停止写入，暂停业务连接和导出。
2. 做一次备份。
3. 优先只退代码，新增的表保留，供对账。
4. 必须退结构时，在新版代码目录运行 `node scripts/migrate.ts down <步数>`。退掉的表里的数据会丢失。
5. 核对组织、数量、摘要、许可，再由所有者恢复写入。

迁移只能从最新的往回退，不能单独退某个阶段。

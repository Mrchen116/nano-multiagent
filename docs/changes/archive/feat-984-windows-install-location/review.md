# feat-984 Windows 桌面端安装位置审查

## 范围与版本

- 审查 spec.md 五个场景、design.md M1-install、数据归属、安装维护和最终 delta。
- executed_base 与 effective_base 为 027726a2fa8930e8e0891ec2e1c4181e8b336b5f。交付前再次 fetch origin develop，未发现上游增量。安装与更新继续共用同一 AppId 和宿主升级调用，独立 Node CLI 仍按原配置定位。
- 首次代码审查 21283c072。归档与契约归并不改变可执行内容。
- validated_at: 58972cae01111d98894aaaa70308810a294c33a2
- effective_through: 58972cae01111d98894aaaa70308810a294c33a2
- 整体结论 Approved。独立执行者 implementation_review。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 选择目录、无法使用的位置与改选 | frontend-experience-review，独立全程画面 | pass | [中文向导操作](https://github.com/Mrchen116/nano-multiagent/actions/runs/49465547911/job/152272967467) 的 000–014 帧。原生目录提示、无效路径返回、换到 D 盘含空格目录、确认与安装完成，最终文字完整。 |
| 推荐位置和自选安装 | product-journey-review，独立旅程 | pass | [Windows 候选包](https://github.com/Mrchen116/nano-multiagent/actions/runs/49462714865/job/152263498990) 的 smoke.ps1 与 install-location.ps1。默认目录无布局登记，拒绝维护改址。无根覆盖打开真实窗口，验证 D 盘运行环境、WebView、数据库、附件目录及默认工作区。 |
| 自动重开和保留资料 | product-journey-review，独立旅程 | pass | 同一作业的 D 盘程序从进程 5428 重开为 4480。受控版本清单与已校验的缓存安装包，调用已安装客户端更新接口，验证原位置、登录身份、节点 ID 和工作区文件。未模拟公网下载或手点按钮。 |
| 旧节点、覆盖失败重试及卸载 | product-journey-review，独立旅程 | pass | [Windows 生命周期](https://github.com/Mrchen116/nano-multiagent/actions/runs/49463015885/job/152264517887) 中既有远端节点在原位置接管，私有安装覆盖为官方、独立任务及资料保留、桌面归属清除。 |
| 路径优先级、接管、跨根资产来源、权限与代码集成 | change-code-review，独立 full + closure | pass | Rust 套件 76 通过、3 忽略，打包 10 项和 Vitest 节点及宿主契约 8 项通过。生成契约检查与工作区构建通过。无模型语义或随包 Skill 改动。 |
| 最终 delta | change-code-review，独立 corrected-delta | aligned | 新增 Windows 安装位置条款，保留旧节点和覆盖契约，不承诺已安装用户迁盘。 |

## Findings 与关闭

- R1-C1 confirmed，初版可能对已有空文件夹重设 ACL。94185310e 拒绝非本应用的已有目录，验证前后 ACL 一致。58972cae0 独立复审 closed。
- R1-C2 confirmed，初版单独覆盖桌面根时会漏查登记的节点根。94185310e 独立解析登记，仍检查每个指针的版本归属。生命周期作业验证两处清理。58972cae0 独立复审 closed。
- 首轮采集未正确定位窗口及连续返回。修正外部录制驱动后完成真实操作。依据画面缩短提示并消除“取消退出”与改选路径的矛盾，最终版本重新录制。

## 流程收口

- 重要目标和关键设计覆盖：单 M1 完成。Windows Server 2022 托管临时桌面，未在个人 Windows 10/11 机器手动测试，旧版布局使用同 AppId 无数据根登记模拟，默认工作区由产品配置解析后写入测试文件，未在 UI 创建助手。没有真实跨发行版本升级。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：aligned，归并至 im/desktop-client。
- 版本变化后保留 / 补验的判断与依据：94185310e 到 58972cae0 仅安装文案，后者已用同一载荷和更新的安装脚本重新打包并验证。e6445b6ee 仅临时开启生命周期作业，d503d0b0a 仅验证工作流和录制驱动。
- 关键旅程录屏：58972cae0 中文选盘、错误重选与安装，01-windows-install.mp4，15 秒。仅本地交付。
- 测试资源回收结果：一次性 GitHub runner 已结束，不触及用户安装。保留开发 worktree 待 PR 审查。
- 交付范围与剩余事项：开发分支，历史用户主动迁盘单独处理。不自动合入或部署。

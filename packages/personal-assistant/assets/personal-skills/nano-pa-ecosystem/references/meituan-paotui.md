# 美团跑腿（官方 `MT-Paotui-For-Client` CLI）

- **官方形态**：美团官方维护的跑腿客户端 Skill/CLI 仓库 `https://github.com/meituan/MT-Paotui-For-Client`（内置 `pt-passport` 离线安装包、`run.sh` / `paotui.js` 与官方 `SKILL.md`）。
- **明确适用范围**：**仅覆盖美团跑腿**（帮取送、帮买、帮取号/排队/搬装/扔杂物等官方跑腿服务的费用预览与发单/支付跳转流程）。
- **严禁越界**：**绝不将本入口冒充为通用美团外卖或大众点评检索**；若主人要求点外卖或查大众点评，必须如实说明未接入且仅覆盖美团跑腿。

## 1. 最小只读环境探测（第一步）

执行只读探测检查本机是否已克隆官方仓库并安装 `pt-passport`：

```bash
command -v pt-passport || true
ls -la "$HOME/MT-Paotui-For-Client/run.sh" "$HOME/.xiaomei-workspace/pt_passport_auth.json" 2>/dev/null || true
```

- **未安装（仅目录可发现）**：如实告知主人本机尚未安装美团跑腿官方工具，征得确认后**直接按下方第 2 节从官方仓库安装**（需本机 Node.js >= 18 与 `git`）。**严禁搜索或安装非官方社区包**。

## 2. 官方一步安装与账号授权（经主人确认后执行）

### 安装官方仓库与内置 `pt-passport`

```bash
git clone https://github.com/meituan/MT-Paotui-For-Client.git "$HOME/MT-Paotui-For-Client"
bash "$HOME/MT-Paotui-For-Client/passport-auth/scripts/install.sh"
```

- `install.sh` 会自动安装仓库内置的 `passport-auth/scripts/mtuser-pt-passport-*.tgz`；若已安装同版本会自动跳过。

### 检查授权状态与官方扫码/链接登录

- 先检查本地缓存 Token（默认缓存于 `~/.xiaomei-workspace/pt_passport_auth.json`，权限 `0600`）：
  ```bash
  pt-passport get-token --client_id ac76c22d257c4c6d9164719eea64ed4b > /dev/null 2>&1
  echo $?
  ```
- 若未授权（退出码非 0），按 `$HOME/MT-Paotui-For-Client/SKILL.md` Step 0 与 `passport-auth/reference.md` 发起两阶段官方授权：
  1. `pt-passport auth get-code --client_id ac76c22d257c4c6d9164719eea64ed4b`（生成授权链接/二维码交由主人在美团 App 确认；**严禁要求用户在聊天正文发送账号密码或短信验证码**）；
  2. 主人确认后执行 `pt-passport auth poll-token --client_id ac76c22d257c4c6d9164719eea64ed4b` 完成登录态落盘。

## 3. 原生执行与发单边界

- 安装完成后，读取 `$HOME/MT-Paotui-For-Client/SKILL.md` 与 `references/commands.md`、`references/params.md` 核对真实命令参数，通过 `sh "$HOME/MT-Paotui-For-Client/run.sh" <command> ...` 原生执行地址校验、可达性检查与**费用预览**。
- 官方支持发单与支付跳转时，沿用官方确认与支付链接流程，但**必须先向主人展示取件地址、收件地址、物品信息与预估费用，获得主人针对本单的明确确认后**才能发起发单（费用 > 100 元时需再次提醒确认）；任何自动验证或未获主人确认的场景下严禁产生真实跑腿订单或扣款。
- 如遇上游个人资格、服务范围、授权失效或余额/支付阻塞，如实说明真实状态与恢复方式。

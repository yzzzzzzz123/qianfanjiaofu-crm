交付项目管理系统：Linux + 宝塔 + Docker 部署交接
交接日期：2026-10-27（北京时间）
应用版本：2.6.1；部署包标识：integration-adjustments-readonly-20261027
已有部署升级前，另读 deploy/联调调整与升级说明.txt，保留原项目名、数据目录和权限配置。

一、本次部署目标

把当前代码部署为可从钉钉访问的 HTTPS 只读联调服务。
这不是功能已全部联通的正式可写版本，不得仅因网页能打开就开放日常维护。
不要上传单文件演示 HTML 代替后端服务，也不要使用原交接包或本机 8094 快照入口作为公网服务。
唯一运行入口是根目录 app.js。镜像只包含程序，没有密钥、业务快照、演示运行数据或个人授权。

二、共享服务器边界

已有多个客户服务；部署人员先确认变更范围和维护时段。
不升级 Docker、宝塔或宿主机 Node.js，不重启 Docker daemon，不执行全局清理。
不替换公共 nginx.conf，不覆盖客户站点，不占用现有端口或数据目录。
专用 Compose 项目、一个 web 容器、独立 bridge 网络、独立数据目录。
容器不使用 privileged、host 网络或 Docker socket，使用非 root 用户。
只将独立应用端口发布到宿主机 127.0.0.1，由宝塔新增专用 HTTPS 子域名转发。
CPU 和内存没有预设值；部署人员按客户高峰余量核定，填入 site.env 后才可启动。
内存与 memory+swap 总额相同，意图禁止本容器额外占用 Swap；需在目标机验证限制实际生效。
现有 Docker 版本、回环端口的网络暴露和主机访问控制需由 IT 核对。Docker 官方说明：28.0.0 以前的版本，同一二层网络内的主机可能访问发布到 localhost 的端口。
若不满足隔离要求，停止本次部署，由 IT 单独处理访问控制，不自动升级共享环境。
日志限定每份 10m、最多 3 份；PID 上限 128 是初始保护值，需观察健康运行情况。

三、先检查，不先启动

1. 将本包解压到专用目录，退出其他项目目录。保留原 ZIP 和 SHA-256。
2. 运行只读检查（报告保存在自己的主目录）：

bash scripts/server-readonly-check.sh > "$HOME/delivery-server-report-20261027.txt" 2>&1

3. 核对客户业务高峰余量、磁盘/inode、Compose 项目命名、宿主机端口、Docker 已发布端口及运行容器。
4. 核对现有 Docker Compose 插件。需要其支持当前配置字段；缺失或不兼容时反馈，不自动安装或升级。
5. 获取专用 HTTPS 域名，并由 IT 确认 DNS、证书和访问范围。当前未提供真实域名或服务器检查结果。

四、准备配置（这些命令由部署人员执行）

在解压后的源码根目录执行：

umask 077
cp deploy/site.env.example deploy/site.env
cp deploy/runtime.env.example deploy/runtime.env
chmod 600 deploy/site.env deploy/runtime.env

填写 deploy/site.env：
- DELIVERY_PROJECT：本服务器上未被使用的专用项目名，后续命令始终使用同一份配置。
- DELIVERY_IMAGE：本次镜像版本标签，保留上次成功标签用于回退。
- DELIVERY_NODE_IMAGE：可信 Node.js 22+ 官方或公司批准镜像；生产交付应记录解析后的镜像 digest，最好使用固定 digest。
- DELIVERY_HOST_PORT：核对后选定的空闲 TCP 端口，1024 到 65535；不要选择 80、443 或任何已用端口。
- DELIVERY_CPUS、DELIVERY_MEMORY：依据实际服务器余量分配，内存使用 m/g 等 Docker 接受的单位。
- DELIVERY_DATA_DIR：已经准备好的专用绝对目录，供容器 UID/GID 1000:1000 读写。

数据目录必须单独创建。先确认目录未被其他服务使用；仅对这个新目录授权，不能递归修改 /www、/srv 或客户目录。
例如 IT 选定 /srv/delivery-pm-ro-20261022-data 后，可在确认它未存在/未被使用后执行：

install -d -m 700 -o 1000 -g 1000 /srv/delivery-pm-ro-20261022-data

上面的路径只是示例，必须与 site.env 中填写的真实专用目录一致。Compose 不会自动创建缺失的宿主机目录。

填写 deploy/runtime.env：
- DINGTALK_APP_KEY、DINGTALK_APP_SECRET、DINGTALK_CORP_ID：同一企业内部应用的正式连接配置。
- BASE_ID：默认保留当前项目 Base。表 ID 和旧表记录映射绑定当前 Base，不能只改此值就迁移到其他 Base。
- OPERATOR_UNION：有权读取业务 Base 的服务账号 UnionId。
- OWNER_UNION：真实部门负责人 UnionId，多个逗号分隔。
- SESSION_SECRET：在服务器本机生成至少 32 字符随机密钥；例如 openssl rand -hex 32，将结果直接填入本机配置。

填好密钥的配置不回传聊天、不进入 Git、不打入镜像或部署 ZIP。
不要把示例文件中的空值当成可运行配置。程序缺少凭据时会明确退出，不会自动切演示。

只读开关由 compose.readonly.yaml 固定覆盖：
MODE=production、READ_ONLY=true、DEV_LOGIN=false、LEGACY_SYNC_ENABLED=false。
HOST=0.0.0.0 是容器内监听地址；宿主机发布地址仍为 127.0.0.1。
不要复制根目录 .env.example 来覆盖这些参数，不要为了能登录而打开模拟身份入口。

五、校验、构建与启动

所有命令均在本包根目录执行。只指定本项目的文件和服务，不影响其他 Compose 项目。
先校验，--quiet 避免把含密钥的完整渲染配置输出到报告：

docker compose --env-file deploy/site.env -f deploy/compose.readonly.yaml config --quiet

通过后，在 IT 认可的维护窗口构建（会读取镜像源，源码构建本身也占用共享宿主机资源，需安排余量）：

docker compose --env-file deploy/site.env -f deploy/compose.readonly.yaml build web

确认本项目没有另一份写入同一数据目录的实例后，启动：

docker compose --env-file deploy/site.env -f deploy/compose.readonly.yaml up -d --no-build web

查看本项目状态：

docker compose --env-file deploy/site.env -f deploy/compose.readonly.yaml ps
docker compose --env-file deploy/site.env -f deploy/compose.readonly.yaml logs --tail 80 web

启动策略为 on-failure:3，避免错误配置反复无限重启。这是联调阶段策略，不表示已经验收服务器重启后的自动恢复。
内置 healthcheck 仅验证本机进程、非演示和只读标志，不验证钉钉权限、真实业务数据读取或登录成功。
通过本机实际选定端口检查 /api/health，预期 ok=true、demo=false、readOnly=true；不得把带凭据配置或令牌放入报告。
进入网页之前，部署人员需按镜像/容器实际状态确认 cpus、memory、memory+swap、pids、日志上限已生效，不能只看配置文件。

六、宝塔 HTTPS 入口

1. 只新增专用子域名站点；前端和 /api/ 保持同一个 HTTPS 域名，不做额外跨域开放。
2. 使用有效证书，配置续期；检查 DNS、证书链和外部访问。
3. 转发到本项目宿主机回环端口。deploy/nginx-location.example.conf 是单个 location 参考，不可替换公共配置。
4. Host 头应保留公网域名；同时传递 X-Forwarded-For、X-Forwarded-Proto。
5. 请求体上限参考 9m；工作量上传接口内部仍执行 8 MiB JSON/5 MiB 单附件限制，其他业务接口仍有自身限制。
6. 修改前备份本次新增站点配置，先通过配置检查，再由 IT 安排平滑加载；不重启整机、Docker daemon 或客户服务。
7. 确认选定应用端口未对公网直接开放，HTTPS 入口为团队唯一访问入口。

七、钉钉入口与身份验证

由有权限的应用管理员配置现有企业内部应用：专用 HTTPS 首页、所需域名/免登设置和受控可见范围，发布测试版本。
先用负责人和两名真实 PM 在电脑、手机钉钉内进入；应识别真实姓名，PM 仅能看有权项目。
开发、销售被关联到项目不代表可以登录；停用成员的旧会话也应被拒绝。
配置与接口权限以当前应用后台和真实请求结果为准，字段已建表或 DWS 账号能读不等于企业应用权限已开通。
此包不包含管理员身份、应用密钥和个人表授权，不可用模拟身份代替真实免登验收。

八、尚未完成的程序接入（不要由部署人员误判成空数据）

1. 8 张核心表已有生产适配代码，本次仍需真实 API 的读取、身份和后续受控写入验收；快照读取不等于实时联通。
2. 工作量清单/版本/明细/附件、评估调整、系统设置和操作日志共 7 张补充表的完整云端读写未完成。
   当前部分模块使用 DATA_DIR 本地文件。空白本地结果不代表云端没有记录，不应据此覆盖或重建云端表。
3. 个人听记 AI 表格字段与标准已准备，多源采集、来源经理授权、AI 版本核验、去重及项目归类尚未联通。
4. 新系统到旧表的持续回写已有实现和测试，但首次真实预览、执行、对账、冲突和重启恢复尚未验收。
5. 听记旧任务的运行位置和迁移停用仍待核查。此镜像不运行 Python/DWS，不创建 cron，不启用听记或旧表回写。
6. 已隐藏待认领听记入口。历史 README/验收文档可能描述旧功能，以当前代码和最新确认范围为准，勿据旧文档恢复此入口。

本次交付以“只读部署成功、真实身份和核心数据可验证”为目标。不要修改 Compose 的只读开关来宣布正式上线。
补齐开发后另行发布并以指定试运行项目做保存、回读、权限、冲突、归档和同步验收，再决定开放使用。

九、停止、备份与回退

停止仅本项目：

docker compose --env-file deploy/site.env -f deploy/compose.readonly.yaml stop web

停服后加密备份 runtime.env、site.env、完整 DATA_DIR、部署源包、镜像标签/digest及专用站点配置；钉钉业务表另由组织备份策略保护。
DATA_DIR 包含 backend-state.json、legacy-sync.json、workload-files/ 等元数据、同步状态与附件，不能只备份其中一个文件。
不在运行中直接复制多个持久文件声称一致备份；备份报告不附密钥和原始客户数据。
若首次联调失败：停本容器，撤销本次新增站点入口，保留数据、配置、镜像和日志供核查。
有上一版时：记录当前配置并停服，恢复上版代码/镜像标签及其匹配配置，保持同一专用项目名，核对数据格式后再启动。
回退代码不自动回退本地业务状态或钉钉表；恢复备份需单独对账，不能覆盖较新的真实业务记录。
不要运行 docker system prune、compose down -v、全局 rm，或删除客户容器、卷和目录。

异常强制退出可能遗留 /data/server.lock。必须先确认本项目没有任何运行实例，再由维护人员核对锁中的 PID/时间后，仅处理这个遗留锁。
不要自动删除锁、backend-state.json 或 legacy-sync.json 来强行启动；未知写入状态和同步 pending 需要先核对。

十、交付回执

填写 deploy/部署回执.txt，回传以下无密钥信息：资源检查结论、URL、部署项目名/镜像版本、限制是否生效、健康检查、电脑/手机钉钉身份结果、待完成项和回退位置。
不要回传 runtime.env、完整 docker inspect、完整 docker compose config、访问令牌或带签名的临时链接。

验证说明
包内有源码、测试、文件哈希清单和本地验证结果。构建机器未安装 Docker，未执行镜像构建/容器启动或目标机验证；由部署人员在目标环境执行以上检查。
网页自动浏览器验收被本机权限设置拦截，本轮没有截图验收。单文件 HTML 是虚构数据只读参考，不是正式服务。

官方配置参考
https://docs.docker.com/reference/compose-file/services/
https://docs.docker.com/engine/containers/resource_constraints/
https://docs.docker.com/engine/network/port-publishing/
